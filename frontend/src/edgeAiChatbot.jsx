import './styles/vistas/edge-ai-chatbot.css';
import { envVal } from './core/runtimeEnv.js';
import React, { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { getSemanticData, loadSemanticData } from "./core/semanticData.js";
import {
  analyzeSemanticInput,
  searchSemanticProducts,
  searchSemanticQueries,
} from "./semanticDispatcher";
import {
  EULE_GUIDED_FLOWS,
  EULE_REPORT_CARDS,
  getGuideById,
  getReportCards,
} from "./data/euleChatKit.js";
import { MASCOTS } from "./components/Mascots.jsx";
import { getActiveVertical } from "./verticals/index.js";
import { readRouteString, subscribeRoute } from './core/router.js';

const API_BASE = envVal('VITE_API_BASE_URL', '/api');
const AUTH_STORAGE_KEY = "pjg_oauth_session";
const NLP_ROUTE_MODE_KEY = "eule_nlp_route_mode_v1";
function getNlpRouteMode() {
  try {
    return localStorage.getItem(NLP_ROUTE_MODE_KEY) || "duck_response";
  } catch {
    return "duck_response";
  }
}

function getStoredAuthForEule() {
  try {
    return JSON.parse(sessionStorage.getItem(AUTH_STORAGE_KEY) || "null");
  } catch {
    return null;
  }
}

async function postDiagnosticNlpFromEule(
  query,
  patientFlags = [],
  routeMode = "duck_response",
  useGoogleApi = true,
) {
  const auth = getStoredAuthForEule();
  const headers = {
    Accept: "application/json",
    "Content-Type": "application/json",
  };
  if (auth?.access_token) headers.Authorization = `Bearer ${auth.access_token}`;
  const res = await fetch(`${API_BASE}/diagnostics/nlp`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      query,
      limit: 5,
      patient_flags: patientFlags,
      route_mode: routeMode,
      use_google_api: useGoogleApi,
    }),
  });
  const payload = await res.json().catch(() => null);
  if (!res.ok)
    throw new Error(payload?.message || payload?.error || `HTTP ${res.status}`);
  return payload;
}

function safeText(value, fallback = "") {
  return String(value || "").trim() || fallback;
}

function parseMedicationName(value) {
  return normalize(
    String(value || "")
      .replace(/\([^)]*\)/g, " ")
      .replace(
        /\b(solo con receta medica|solo con receta|receta medica|venta bajo receta|otc|adultos?)\b/g,
        " ",
      )
      .replace(/\b\d+(mg|ml|g|mcg|%)\b/g, " ")
      .replace(/[^a-zA-ZáéíóúÁÉÍÓÚñÑ0-9 ]+/g, " "),
  );
}

function matchMedicationToCatalog(medication, products = []) {
  if (!medication || !products?.length) return null;
  const med = parseMedicationName(medication);
  if (med.length < 4) return null;
  const medTokens = med.split(/\s+/).filter((w) => w.length >= 4);
  let best = null;
  let bestScore = 0;
  for (const p of products) {
    const fields = [
      p.name,
      p.genericName,
      p.chemicalCompound,
      p.active,
      p.presentation,
    ]
      .filter(Boolean)
      .map(normalize);
    let score = 0;
    for (const f of fields) {
      if (!f) continue;
      if (f.includes(med) || med.includes(f)) score += 6;
      for (const token of medTokens) if (f.includes(token)) score += 2;
    }
    if (score > bestScore) {
      bestScore = score;
      best = p;
    }
  }
  return bestScore >= 2 ? best : null;
}

function collectPatientFlagsFromText(query = "") {
  const q = normalize(query);
  const flags = [];
  const add = (ok, flag) => {
    if (ok) flags.push(flag);
  };
  add(/embaraz|gestant|encinta/.test(q), "embarazo");
  add(/lactancia|doy pecho|amamant/.test(q), "lactancia");
  add(/diabet|glucosa|azucar alta|insulina|metformina/.test(q), "diabetes");
  add(
    /adulto mayor|anciano|tercera edad|7\d anos|8\d anos|9\d anos/.test(q),
    "adulto_mayor",
  );
  add(
    /higado graso|hepatic|hepatitis|cirrosis|transaminasas|esteatosis/.test(q),
    "higado_graso_hepatico",
  );
  add(/renal|rinon|riñon|dialisis|creatinina/.test(q), "renal");
  add(
    /warfarina|rivaroxaban|apixaban|clopidogrel|anticoagul/.test(q),
    "anticoagulantes",
  );
  add(
    /hipertension|presion alta|cardiac|corazon|arritmia/.test(q),
    "hipertension_cardiaco",
  );
  add(/inmunosuprim|quimioterapia|trasplante|vih/.test(q), "inmunosupresion");
  add(/bebe|niño|nino|pediatr|menor/.test(q), "pediatrico");
  return [...new Set(flags)];
}

function buildDuckDbNlpAnswer(
  query,
  nlpPayload,
  products = [],
  fallbackAnswer = null,
  assistantName = "Asistente",
) {
  const top = nlpPayload?.top || null;
  const safety = nlpPayload?.safety || {};
  const stockHits = Array.isArray(nlpPayload?.stock_hits) ? nlpPayload.stock_hits.slice(0, 3) : [];
  if (!nlpPayload?.ok || !top) {
    return {
      ...(fallbackAnswer || {}),
      route: "diagnostics",
      title: "Sin coincidencia clínica fuerte",
      text: "No encontré una coincidencia suficientemente clara. Registra el caso y valida con el químico farmacéutico antes de orientar o vender.",
      steps: [
        "Completar edad, sexo, duración y antecedentes.",
        "Preguntar alergias, embarazo/lactancia, diabetes, hígado, riñón y medicamentos actuales.",
        "Derivar si hay signos de alarma o duda clínica.",
      ],
      primaryLabel: "Abrir diagnóstico",
      tags: ["base sanitaria", "sin coincidencia", "seguridad"],
      posProduct: null,
      posProductLabel: null,
      normalized: nlpPayload?.normalized || normalize(query),
    };
  }

  const omit = Boolean(
    safety.omit ||
    top.omit_by_dataset_rule ||
    String(top.omitir_si_alergia_o_riesgo || "")
      .toLowerCase()
      .startsWith("s"),
  );
  const rx = Boolean(top.necesita_receta);
  const riskLevel = safeText(safety.level || top.nivel_riesgo, "No indicado");
  const diagnosis = safeText(top.diagnostico_presuntivo, "Consulta sanitaria");
  const medication = safeText(
    top.medicamento_sugerido,
    "Sin medicamento sugerido",
  );
  const confidence = Number(top.confidence_pct || 0);
  const patientFlags = (safety.matched_groups || []).map((x) =>
    String(x).replaceAll("_", " "),
  );
  const reason = safeText(
    (safety.reasons || [])[0] || top.motivo_omitir,
    "Validar por seguridad antes de vender.",
  );
  const action = safeText(
    safety.action || top.accion_segura_si_omite,
    "Derivar a químico farmacéutico/médico si hay riesgo o signos de alarma.",
  );

  let title = omit
    ? `${assistantName} bloqueó la venta automática`
    : rx
      ? "Caso con receta requerida"
      : "Orientación segura";
  let text = omit
    ? `Posible coincidencia: ${diagnosis}. No recomiendo vender por sugerencia automática. Motivo: ${reason}`
    : `Posible coincidencia: ${diagnosis}. Opción referencial: ${medication}. Confianza: ${confidence}%. Riesgo: ${riskLevel}.`;
  if (rx && !omit)
    text += " Requiere receta o validación profesional antes de dispensar.";
  if (patientFlags.length)
    text += ` Grupo/riesgo detectado: ${patientFlags.join(", ")}.`;

  const steps = [
    safeText(
      top.pregunta_tamizaje,
      "Confirmar síntomas, duración y severidad.",
    ),
    "Preguntar alergias, embarazo/lactancia, diabetes, adulto mayor, hígado graso/enfermedad hepática, riñón y anticoagulantes.",
    omit
      ? action
      : "Si no hay riesgo ni signos de alarma, validar con Q.F. antes de pasar al POS.",
  ];

  let posProduct = null;
  let posProductLabel = null;
  let secondaryRoute = null;
  let secondaryLabel = "";
  if (!omit && !rx) {
    posProduct = matchMedicationToCatalog(medication, products);
    posProductLabel = posProduct?.name || null;
  }

  if (!posProduct && stockHits.length) {
    secondaryRoute = "inventory";
    secondaryLabel = "Ver stock en inventario";
  }

  return {
    route: "diagnostics",
    // Cuando hay posProduct ya se muestra el botón "🛒 Vender {producto}"
    // (ver render de m.posProduct más abajo) — un secondaryRoute="pos" con
    // label "Evaluar venta de X" ahí mismo era una acción duplicada.
    secondaryRoute,
    title,
    text,
    steps,
    primaryLabel: "Abrir diagnóstico",
    secondaryLabel,
    tags: [
      ...new Set(
        [
          "base sanitaria",
          riskLevel,
          rx ? "requiere receta" : "sin receta detectada",
          omit ? "omitir venta" : "tamizaje obligatorio",
        ].filter(Boolean),
      ),
    ],
    normalized: nlpPayload?.normalized || normalize(query),
    posProduct,
    posProductLabel,
    nlpSafetyOmit: omit,
    nlpPayload,
    caseQuery: query,
    // Antes se listaba un botón "Abrir {producto}" por cada stockHit — poco
    // útil y ruidoso; el botón "Vender {producto}" ya cubre la acción real.
    actions: [],
  };
}

const routeMap = {
  pos: "Punto de venta",
  cash: "Caja",
  sales: "Ventas",
  sales_quotes: "Cotizaciones",
  sales_orders: "Órdenes de venta",
  purchases: "Compras",
  purchase_reorder: "Reabastecimiento",
  purchase_rfq: "RFQ",
  purchase_orders: "Órdenes de compra",
  catalog: "Productos y lotes",
  inventory: "Inventario",
  billing: "SUNAT",
  digemid: "Alertas DIGEMID",
  reports: "Reportes",
  compliance: "Formatos sanitarios",
  delivery: "Delivery",
  diagnostics: "Asistente de botica",
  customers: "Clientes",
  settings: "Configuración",
};

function normalize(value) {
  return String(value || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}
function isCashOpen(ctx) {
  return ctx?.cashSession?.status === "open";
}
function getLowStockItems(products = []) {
  return (products || [])
    .map((p) => ({
      ...p,
      stockValue: Number(p.stock || 0),
      minValue: Number(p.minStock || p.min_stock || p.min || 10),
    }))
    .filter((p) => p.stockValue <= p.minValue)
    .sort((a, b) => a.stockValue - a.minValue - (b.stockValue - b.minValue));
}
function describeLowStock(items = []) {
  if (!items.length)
    return "No detecto productos por debajo del mínimo configurado.";
  return items
    .slice(0, 5)
    .map(
      (p) =>
        `${p.name || p.product} — stock ${p.stockValue}, mínimo ${p.minValue}`,
    )
    .join("; ");
}
function inferFlow(query, semanticRoute) {
  const q = normalize(query);
  // Rubros sin capa clínica (market): jamás rutear a diagnóstico/tamizaje —
  // toda consulta cae en los flujos de negocio (ventas/stock/reportes).
  const clinicalEnabled = getActiveVertical().assistant.clinical !== false;
  if (
    /registrar producto|nuevo producto|crear producto|agregar producto|alta de producto|cargar producto/.test(
      q,
    )
  )
    return "register_product";
  if (
    /bajo stock|stock bajo|stock minimo|minimo de stock|reponer|reabastecer|reabastecimiento|que debo comprar|necesito comprar|comprar medicamento/.test(
      q,
    )
  )
    return "stock_reorder";

  // Explicit navigation patterns take priority over clinical semantic route
  if (/sunat|cdr|greenter|enviar.*sunat|sunat.*enviar|pendiente.*sunat|sunat.*pendiente|documento.*enviar|por enviar/.test(q))
    return "billing";
  if (/cumpleano|birthday|fecha.*nacimiento/.test(q)) return "customers";
  if (/digemid|alerta|bloquear|cuarentena/.test(q)) return getActiveVertical().capabilities.digemid ? "digemid" : "business";
  if (/reporte|analitica|heatmap|dashboard/.test(q)) return "reports";

  if (
    /cliente|paciente|sintoma|fiebre|calentura|dolor|tos|gripe|resfrio|diarrea|vomito|nausea|alergia|roncha|picazon|garganta|cabeza|muela|ardor|orinar|cistitis|infeccion urinaria/.test(
      q,
    ) ||
    semanticRoute === "diagnostics"
  )
    return clinicalEnabled ? "diagnostics" : "business";
  if (/caja|apertura|aperturar|abrir turno/.test(q)) return "cash_open";
  if (/cerrar caja|cierre|arqueo|cuadre/.test(q)) return "cash_close";
  if (/venta|vender|cobrar|ticket|boleta|yape|plin|tarjeta|efectivo/.test(q))
    return "sale";
  if (/compra|proveedor|rfq|orden de compra|recepcion|recibir lote/.test(q))
    return "purchase";
  if (/inventario|lote|vencimiento|almacen|kardex|transferencia/.test(q))
    return "inventory";
  if (/factura|boleta/.test(q)) return "billing";
  if (semanticRoute === "diagnostics" && !clinicalEnabled) return "business";
  return semanticRoute || "pos";
}

// Match query to a real product in the catalog
function matchProductInCatalog(query, products) {
  if (!query || !products?.length) return null;
  const q = normalize(query);
  // Try to find explicit product mention in query
  const allProds = products;
  let best = null;
  let bestScore = 0;
  for (const p of allProds) {
    const fields = [
      p.name,
      p.genericName,
      p.chemicalCompound,
      p.active,
      p.presentation,
    ]
      .filter(Boolean)
      .map(normalize);
    const score = fields.reduce(
      (s, f) =>
        s +
        (q.includes(f.slice(0, 8))
          ? 2
          : f.split(" ").some((w) => w.length > 4 && q.includes(w))
            ? 1
            : 0),
      0,
    );
    if (score > bestScore) {
      bestScore = score;
      best = p;
    }
  }
  return bestScore > 0 ? best : null;
}

function buildAnswer(query, products, ctx, options = {}) {
  const routeMode = options.routeMode || getNlpRouteMode();
  const guide = options.guide || null;
  const assistantName = safeText(options.assistantName, "Asistente");
  const allowClinicalSemantic = routeMode === "semantic_duck_response";
  const semanticDispatcherData = getSemanticData();
  const results = searchSemanticQueries(query, {
    data: semanticDispatcherData,
    context: "all",
    limit: 5,
  });
  const top = results[0];
  const productsHit = allowClinicalSemantic
    ? searchSemanticProducts(query, { data: semanticDispatcherData, limit: 4 })
    : [];
  const diag = analyzeSemanticInput(query, { data: semanticDispatcherData });
  const flow = inferFlow(query, top?.route);
  const strongSemanticHit = !!top && Number(top.score || 0) >= 0.12;
  const semanticClinicalHit =
    allowClinicalSemantic &&
    strongSemanticHit &&
    (top.intent === "consulta_sintoma" ||
      top.intent === "derivacion_sanitaria" ||
      top.category === "clinico");
  const lowStock = getLowStockItems(products);
  const productNames = [
    ...new Set(
      [
        top?.recommendedProduct,
        top?.product,
        ...(top?.recommendedProducts || []),
        ...(top?.medications || []),
        ...productsHit.map((p) => p.name),
      ].filter(Boolean),
    ),
  ]
    .slice(0, 4)
    .join(", ");
  let route = flow;
  let title = `${assistantName} operativo`;
  let text =
    top?.answer ||
    "Te llevo al flujo correcto y te marco los pasos mínimos para operar sin saltos.";
  let primaryLabel = `Ir a ${routeMap[route] || route}`;
  let secondaryRoute = null;
  let secondaryLabel = "";
  let steps = [];
  let posProduct = null; // product to inject directly into POS cart
  let posProductLabel = null;

  // Try to detect a product to inject into POS for diagnostic flows
  const catalogMatch = matchProductInCatalog(query, products);

  if (flow === "register_product") {
    route = "catalog";
    title = "Registrar nuevo producto";
    text =
      "Te llevo al formulario de registro. Necesitas: nombre comercial, principio activo, registro sanitario, lote, stock inicial y precio de venta.";
    steps = [
      "Nombre comercial y principio activo.",
      "Registro sanitario (EE-00000 / BE-00000).",
      "Lote inicial y vencimiento.",
      "Stock y precio de venta.",
      "Guardar producto.",
    ];
    primaryLabel = "Registrar producto";
    return {
      route,
      secondaryRoute,
      title,
      text,
      steps,
      primaryLabel,
      secondaryLabel,
      tags: ["catalog", "producto nuevo"],
      normalized: diag.normalized,
      posProduct: null,
      posProductLabel: null,
      openCatalogCreate: true,
    };
  } else if (flow === "diagnostics") {
    route = "diagnostics";
    title = semanticClinicalHit ? "Respuesta clínica" : "Diagnóstico semántico";
    text = semanticClinicalHit
      ? `${top.answer}${productNames ? ` Referencias útiles: ${productNames}.` : ""}`
      : `Te llevo al caso clínico. Completa edad, duración, alergias, embarazo si aplica, medicamentos actuales y signos de alarma.${productNames ? ` Referencias útiles: ${productNames}.` : ""}`;
    steps = semanticClinicalHit
      ? [
          "Validar edad, embarazo y alergias.",
          "Confirmar signos de alarma.",
          "Derivar al químico farmacéutico si corresponde.",
        ]
      : [
          "Registrar consulta.",
          "Validar señales de alarma.",
          "Orientar al QF.",
          "Derivar si hay fiebre alta persistente, dificultad respiratoria, convulsión, bebé, embarazo o deterioro.",
        ];
    primaryLabel = semanticClinicalHit ? "Abrir caso" : "Ir a diagnóstico";
    // If the semantic search found related products that match our catalog, offer POS shortcut
    if (productsHit.length > 0 && products?.length) {
      const firstHitName = productsHit[0]?.name || "";
      const catalogProd = products.find((p) =>
        normalize(p.name).includes(normalize(firstHitName).slice(0, 8)),
      );
      if (catalogProd) {
        posProduct = catalogProd;
        posProductLabel = catalogProd.name;
      }
    }
    // Also check if the query itself mentions a product name
    if (!posProduct && catalogMatch) {
      posProduct = catalogMatch;
      posProductLabel = catalogMatch.name;
    }
    if (
      semanticClinicalHit &&
      !secondaryRoute &&
      top.route &&
      top.route !== "diagnostics"
    ) {
      secondaryRoute = top.route;
      secondaryLabel = `Abrir ${routeMap[top.route] || top.route}`;
    }
  } else if (flow === "stock_reorder") {
    route = "purchase_reorder";
    title = lowStock.length
      ? `Alerta de compra: ${lowStock.length} medicamento(s) bajo stock`
      : "Reabastecimiento sin quiebre detectado";
    text = lowStock.length
      ? `Sí, conviene evaluar compra/reposición. ${describeLowStock(lowStock)}.`
      : "No encuentro productos por debajo del mínimo configurado.";
    steps = [
      "Revisar bajo stock.",
      "Generar RFQ u orden de compra.",
      "Validar proveedor, lote y vencimiento al recibir.",
    ];
    primaryLabel = "Ir a Reabastecimiento";
    secondaryRoute = "inventory";
    secondaryLabel = "Revisar inventario";
  } else if (flow === "cash_open") {
    route = "cash";
    title = "Apertura de caja Perú";
    text =
      "Abre caja con fondo inicial en PEN, turno, terminal y responsable. Luego podrás vender por efectivo, Yape, Plin, tarjeta o transferencia.";
    steps = [
      "Registrar turno y terminal.",
      "Ingresar fondo inicial.",
      "Confirmar responsable.",
      "Habilitar POS.",
    ];
  } else if (flow === "cash_close") {
    route = "cash";
    title = "Cierre y arqueo de caja";
    text =
      "Cuadra por método de pago peruano: efectivo, Yape, Plin, tarjeta POS y transferencia. Si hay diferencia mayor al límite, solicita aprobación administrativa.";
    steps = [
      "Contar efectivo por denominación.",
      "Validar Yape/Plin con capturas o vouchers.",
      "Registrar diferencias.",
      "Cerrar e imprimir reporte.",
    ];
  } else if (flow === "sale") {
    route = isCashOpen(ctx) ? "pos" : "cash";
    title = isCashOpen(ctx) ? "Venta POS segura" : "Antes de vender: abre caja";
    text = isCashOpen(ctx)
      ? "Caja abierta. Puedes vender validando stock, lote, receta si aplica, pago mixto y comprobante."
      : "La caja está cerrada. Primero abre caja para mantener el control y cuadre.";
    steps = isCashOpen(ctx)
      ? [
          "Buscar producto.",
          "Validar lote/vencimiento.",
          "Cobrar con método de pago.",
          "Emitir ticket/comprobante.",
        ]
      : ["Abrir caja.", "Volver al POS.", "Registrar venta."];
    primaryLabel = isCashOpen(ctx) ? "Ir al POS" : "Ir a Caja";
    // For sale flow, try to inject product if mentioned
    if (catalogMatch && isCashOpen(ctx)) {
      posProduct = catalogMatch;
      posProductLabel = catalogMatch.name;
    }
  } else if (flow === "purchase") {
    route = "purchase_rfq";
    title = "Compra real con proveedor y lote";
    text =
      "Usa el flujo: cotización → orden de compra → recepción → ingreso de lote. Evita registrar compras sueltas sin recepción.";
    steps = [
      "Crear cotización.",
      "Convertir a OC aprobada.",
      "Recibir mercadería con lote/vencimiento.",
      "Actualizar inventario.",
    ];
  } else if (flow === "inventory") {
    route = "inventory";
    title = "Inventario / almacén";
    text =
      "Revisa stock real por lote, ubicación, vencimiento, cuarentena y movimientos de inventario.";
    steps = [
      "Revisar lote y ubicación.",
      "Transferir o ajustar con sustento.",
      "Adjuntar evidencia si aplica.",
    ];
  } else if (flow === "billing") {
    route = "billing";
    title = "SUNAT / comprobantes";
    text =
      "Gestiona boleta/factura, Greenter, CDR, anulación o nota de crédito desde documentos reales. Los documentos pendientes de envío aparecen en el dashboard y en el módulo SUNAT.";
    steps = [
      "Revisar documentos con estado pendiente o error.",
      "Reenviar a SUNAT con un clic.",
      "Confirmar CDR y estado aceptado.",
    ];
    primaryLabel = "Ir a SUNAT";
  } else if (flow === "customers") {
    route = "customers";
    title = "Próximos cumpleaños de clientes";
    text =
      "El widget de cumpleaños del dashboard muestra los clientes con cumpleaños en los próximos 30 días. También puedes gestionar la lista completa desde el módulo de Clientes.";
    steps = [
      "Revisar cumpleaños desde el dashboard.",
      "Ir a Clientes para ver el listado completo.",
      "Contactar al cliente y ofrecer un descuento especial.",
    ];
    primaryLabel = "Ir a Clientes";
  } else if (flow === "digemid") {
    route = "digemid";
    title = "Alerta DIGEMID";
    text =
      "Registra código de alerta, producto/lote afectado y acción sanitaria. Bloquea o cuarentena si corresponde.";
    secondaryRoute = "inventory";
    secondaryLabel = "Ver lote en inventario";
  } else if (flow === "reports") {
    route = "reports";
    title = "Reportes y analítica";
    text =
      "Abre reportes para ver ventas, compras, caja e inventario desde API.";
  }

  if (guide) {
    route = guide.route || route;
    title = guide.title || title;
    text =
      guide.assistantGoal ||
      guide.description ||
      text;
    steps = [
      ...(guide.steps || []),
      ...(guide.followUps || []).slice(0, 2),
    ];
    primaryLabel = guide.primaryLabel || primaryLabel;
    secondaryRoute = guide.secondaryRoute || secondaryRoute;
    secondaryLabel = guide.secondaryLabel || secondaryLabel;
    if (guide.opener && !guide.steps?.length) {
      steps = [guide.opener, ...(guide.followUps || []).slice(0, 2)];
    }
  }

  return {
    route,
    secondaryRoute,
    title,
    text,
    steps,
    primaryLabel,
    secondaryLabel,
    tags: [
      ...new Set(
        [
          flow,
          top?.intent,
          ...(diag.intentHits || []).slice(0, 1).map((i) => i.intent),
        ].filter(Boolean),
      ),
    ],
    normalized: diag.normalized,
    posProduct, // product object to inject into POS cart
    posProductLabel, // display name
    caseQuery: query,
  };
}

// ── Business query detection ──────────────────────────────────────────────────
// Palabras que SIEMPRE van al backend de Eule (datos reales), sin importar lo que diga Gemini route
const BIZ_RE = /\bsunat\b|venta|vendido|vend[ií]|cobro|ingreso|factur|ticket|boleta|\bstock\b|inventario|existencia|disponible|reponer|agota|receta|\bcaja\b|cajero|turno|arqueo|\bvenc|caduc|expir|cumple|cumplea|\bdigemid\b|alertas?|lote falso|vencido|resumen|reporte|dashboard|como.*voy|situaci[oó]n|cuanto.*hoy|hoy.*vend|cuanto.*ingres|cuanto.*queda|hay.*stock|poco.*stock|cuantas.*caja|cuanto.*caj|que.*vence|que.*venci|cuanto.*vend|cuanto.*fact|cuanto.*boleta|cuanto.*ticket|que.*vend|que.*venci|que.*vence/i;
function isBizQuery(text) { return BIZ_RE.test(text); }

async function postEuleAsk(query, guide = null) {
  const auth = getStoredAuthForEule();
  const headers = { Accept: 'application/json', 'Content-Type': 'application/json' };
  if (auth?.access_token) headers.Authorization = `Bearer ${auth.access_token}`;
  if (auth?.tenant) headers['X-Tenant-Slug'] = auth.tenant;
  const res = await fetch(`${API_BASE}/eule/ask`, {
    method: 'POST', headers,
    body: JSON.stringify({ query, guide }),
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`);
  return data;
}

async function postEuleRoute(query, guide = null) {
  const auth = getStoredAuthForEule();
  const headers = { Accept: 'application/json', 'Content-Type': 'application/json' };
  if (auth?.access_token) headers.Authorization = `Bearer ${auth.access_token}`;
  if (auth?.tenant) headers['X-Tenant-Slug'] = auth.tenant;
  const res = await fetch(`${API_BASE}/eule/ask`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ query, mode: 'route', guide }),
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`);
  return data;
}

// ── Chart component — supports bar (vertical), hbar (horizontal), line ────────
function MiniChart({ chart }) {
  if (!chart?.values?.length) return null;
  const { type = 'bar', title, labels = [], values = [], color } = chart;
  const accent  = color || '#3b82f6';
  const accentA = accent + '28';
  const max     = Math.max(...values, 1);
  const wrap    = { margin: '10px 0 4px', borderRadius: 10, padding: '8px 12px', background: 'rgba(0,0,0,.04)' };
  const ttl     = title && (
    <div style={{ fontSize: 10, fontWeight: 700, opacity: .6, marginBottom: 6, textTransform: 'uppercase', letterSpacing: '.05em' }}>{title}</div>
  );

  // ── horizontal bar (best for product lists with long names) ──────────────
  if (type === 'hbar') {
    return (
      <div style={wrap}>
        {ttl}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
          {values.map((v, i) => (
            <div key={i} style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <span style={{ width: 120, flexShrink: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: 10, color: 'var(--text-2)' }}>
                {labels[i] || ''}
              </span>
              <div style={{ flex: 1, height: 13, background: 'rgba(0,0,0,.07)', borderRadius: 99, overflow: 'hidden' }}>
                <div style={{
                  height: '100%', borderRadius: 99, background: accent,
                  width: `${Math.max(max > 0 ? 2 : 0, Math.round((v / max) * 100))}%`,
                  transition: 'width .35s ease',
                }} />
              </div>
              <span style={{ width: 30, textAlign: 'right', fontSize: 11, fontWeight: 700, color: 'var(--text)', flexShrink: 0 }}>{v}</span>
            </div>
          ))}
        </div>
      </div>
    );
  }

  // ── line chart (best for time series) ────────────────────────────────────
  if (type === 'line') {
    const VW = 300, VH = 72, px = 12, py = 10;
    const n  = values.length;
    const xOf = (i) => n <= 1 ? VW / 2 : px + (i / (n - 1)) * (VW - px * 2);
    const yOf = (v) => py + (1 - v / max) * (VH - py * 2);
    const pts = values.map((v, i) => `${xOf(i)},${yOf(v)}`).join(' ');
    const area = n >= 2
      ? `${pts} ${xOf(n - 1)},${VH} ${xOf(0)},${VH}`
      : null;
    return (
      <div style={wrap}>
        {ttl}
        <svg width="100%" viewBox={`0 0 ${VW} ${VH + 14}`} style={{ display: 'block' }}>
          {area && <polygon points={area} fill={accentA} />}
          {n >= 2 && (
            <polyline points={pts} fill="none" stroke={accent} strokeWidth="2"
              strokeLinejoin="round" strokeLinecap="round" />
          )}
          {values.map((v, i) => (
            <g key={i}>
              <circle cx={xOf(i)} cy={yOf(v)} r={2.8} fill={accent} />
              {v > 0 && (
                <text x={xOf(i)} y={yOf(v) - 5} textAnchor="middle" fontSize={7} fill="rgba(0,0,0,.55)">{v}</text>
              )}
              {labels[i] && (
                <text x={xOf(i)} y={VH + 12} textAnchor="middle" fontSize={7} fill="rgba(0,0,0,.4)">{labels[i]}</text>
              )}
            </g>
          ))}
        </svg>
      </div>
    );
  }

  // ── vertical bar (default — best for small categorical comparisons) ───────
  const VW = 300, VH = 80, px = 6, gap = 3;
  const n   = values.length;
  const bW  = Math.max(8, Math.floor((VW - px * 2 - gap * (n - 1)) / Math.max(n, 1)));
  return (
    <div style={wrap}>
      {ttl}
      <svg width="100%" viewBox={`0 0 ${VW} ${VH}`} style={{ display: 'block' }}>
        {values.map((v, i) => {
          const bh = Math.max(v > 0 ? 4 : 0, Math.round((v / max) * (VH - 18)));
          const x  = px + i * (bW + gap);
          const y  = VH - bh - 14;
          return (
            <g key={i}>
              <rect x={x} y={VH - 14} width={bW} height={0.5} fill="rgba(0,0,0,.1)" />
              <rect x={x} y={y} width={bW} height={bh} rx={2} fill={accent} fillOpacity=".82" />
              {v > 0 && <text x={x + bW / 2} y={y - 2} textAnchor="middle" fontSize={7} fill="rgba(0,0,0,.55)">{v}</text>}
              {labels[i] && <text x={x + bW / 2} y={VH - 2} textAnchor="middle" fontSize={7} fill="rgba(0,0,0,.4)">{labels[i]}</text>}
            </g>
          );
        })}
      </svg>
    </div>
  );
}

const EuleSafeDockRoutes = new Set([
  "cash",
  "pos",
  "delivery",
  "sales_orders",
  "sales_quotes",
  "sales_invoices",
  "inventory",
  "reports",
  "purchase_orders",
  "purchase_reorder",
]);

function getCurrentHashRoute() {
  if (typeof window === "undefined") return "";
  return String(readRouteString() || "").replace(/^\/+/, "") || "pos";
}

const WA_QUICK_REPLIES = [
  { icon: '💰', label: 'Ventas de hoy',    query: '¿Cuánto vendí hoy?' },
  { icon: '📦', label: 'Poco stock',       query: '¿Qué productos tienen poco stock?' },
  { icon: '⏰', label: 'Por vencer',       query: '¿Qué productos vencen pronto?' },
  { icon: '🏧', label: 'Estado de caja',   query: '¿Cómo está la caja ahora?' },
  { icon: '🧾', label: 'Cerrar caja',      query: 'Necesito cerrar la caja', guideId: 'cierre_caja' },
  { icon: '📤', label: 'Docs SUNAT',       query: '¿Cuántos documentos se enviaron a SUNAT?' },
  { icon: '🎂', label: 'Cumpleaños',       query: '¿Quién cumple años esta semana?' },
  { icon: '📊', label: 'Resumen del día',  query: 'Dame un resumen del día de hoy' },
  {
    icon: '🩺',
    label: 'Síntomas',
    query: 'Cliente con síntomas de gripe',
    guideId: 'consulta_sintoma',
  },
];

function buildGuideContext(guide, stepIndex = 0, stepQuestion = "") {
  if (!guide) return null;
  const stepLabel = guide.steps?.[stepIndex] || stepQuestion || guide.opener || "";
  return {
    id: guide.id,
    title: guide.title,
    route: guide.route,
    module: guide.module,
    badge: guide.badge,
    assistant_goal: guide.assistantGoal,
    step_index: stepIndex,
    step_label: stepLabel,
    expected_answer: guide.assistantGoal,
    opening: guide.opener,
    follow_ups: guide.followUps || [],
  };
}

function buildDefaultClinicalGuide() {
  const guide = getGuideById("consulta_sintoma");
  return buildGuideContext(guide, 0, guide?.opener || "");
}

function isGuideRelevantToQuery(guide, query) {
  if (!guide) return false;
  const q = normalize(query);
  if (!q) return true;
  const hay = normalize(
    [
      guide.id,
      guide.title,
      guide.route,
      guide.module,
      guide.badge,
      guide.opener,
      ...(guide.steps || []),
      ...(guide.followUps || []),
      guide.assistantGoal,
    ]
      .filter(Boolean)
      .join(" "),
  );
  const qTokens = q.split(/\s+/).filter((token) => token.length >= 4);
  return hay.includes(q) || q.includes(hay.slice(0, 12)) || qTokens.some((token) => hay.includes(token));
}


export function EdgeAiChatbot({
  setView,
  products,
  cashSession,
  sales,
  purchases,
  digemidAlerts,
  currentUser,
  toast,
  mascotId = 'saludsito',
  assistantName = '',
  onAddProductToPos,
}) {
  const mascotInfo = MASCOTS[mascotId] || MASCOTS.saludsito;
  const MascotSVG = mascotInfo.Component;
  const assistantLabel = safeText(assistantName, mascotInfo.name || 'Asistente');
  const verticalAssistant = getActiveVertical().assistant;
  const quickReplies = verticalAssistant.quickReplies || WA_QUICK_REPLIES;
  const [open, setOpen] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [input, setInput] = useState("");
  const [thinking, setThinking] = useState(false);
  const [showGuides, setShowGuides] = useState(false);
  const [activeGuideId, setActiveGuideId] = useState("");
  const [activeGuideStep, setActiveGuideStep] = useState(0);
  const [hidden, setHidden] = useState(() => {
    try {
      // Oculto por defecto: solo se ve si el usuario lo mostró alguna vez.
      return localStorage.getItem("eule_fab_hidden_v1") !== "0";
    } catch {
      return true;
    }
  });
  const [currentRoute, setCurrentRoute] = useState(getCurrentHashRoute);
  const [messages, setMessages] = useState([]);
  const messagesEndRef = useRef(null);
  const ctx = useMemo(
    () => ({ cashSession, sales, purchases, digemidAlerts, currentUser }),
    [cashSession, sales, purchases, digemidAlerts, currentUser],
  );
  const lowStock = useMemo(() => getLowStockItems(products), [products]);
  const [semanticReady, setSemanticReady] = useState(() => !!getSemanticData());
  useEffect(() => {
    if (!open || semanticReady) return;
    let alive = true;
    loadSemanticData().then(() => { if (alive) setSemanticReady(true); });
    return () => { alive = false; };
  }, [open, semanticReady]);
  const stats = useMemo(() => {
    const semanticData = getSemanticData();
    return {
      queries: semanticData?.queries?.length || 0,
      products: semanticData?.products?.length || 0,
      diagnoses: semanticData?.diagnoses?.length || 0,
    };
  }, [semanticReady]);
  const activeGuide = useMemo(
    () => getGuideById(activeGuideId),
    [activeGuideId],
  );
  const safeDock = EuleSafeDockRoutes.has(currentRoute);

  useEffect(() => {
    const syncRoute = () => setCurrentRoute(getCurrentHashRoute());
    syncRoute();
    const unsub = subscribeRoute(syncRoute);
    return () => unsub();
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem("eule_fab_hidden_v1", hidden ? "1" : "0");
    } catch {}
    if (hidden) setOpen(false);
  }, [hidden]);

  // Low-stock info is available via quick prompt "productos con bajo stock" — not auto-injected

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, thinking]);

  const goRoute = (route, sourceTitle = "", options = {}) => {
    if (!route) return;
    setView(route);
    if (options.openCatalogCreate) {
      setTimeout(() => {
        try {
          window.dispatchEvent(new CustomEvent("eule:open-catalog-create"));
        } catch {}
      }, 200);
    }
    if (route === "diagnostics") {
      const caseQuery = String(options.caseQuery || "").trim();
      if (caseQuery) {
        try {
          localStorage.setItem(
            "eule_diagnostic_prefill_v1",
            JSON.stringify({ query: caseQuery, ts: Date.now() }),
          );
        } catch {}
        setTimeout(() => {
          try {
            window.dispatchEvent(
              new CustomEvent("eule:open-diagnostic-case", {
                detail: { query: caseQuery },
              }),
            );
          } catch {}
        }, 260);
      }
    }
    if (sourceTitle)
      toast?.(`${sourceTitle}: abriendo ${routeMap[route] || route}`, "info");
  };

  const goRouteThenAddProduct = (route, product, sourceTitle = "") => {
    if (!route) return;
    setView(route);
    if (product && onAddProductToPos) {
      // Small delay to let POS view mount
      setTimeout(() => {
        onAddProductToPos(product);
        toast?.(`${product.name} agregado al carrito desde ${assistantLabel}`, "success");
      }, 350);
    }
    if (sourceTitle)
      toast?.(`${sourceTitle}: abriendo ${routeMap[route] || route}`, "info");
    setOpen(false);
  };

  const send = async (value = input, meta = {}) => {
    const text = String(value || "").trim();
    if (!text || thinking) return;
    const defaultClinicalGuide =
      inferFlow(text, null) === "diagnostics" ? buildDefaultClinicalGuide() : null;
    const activeGuideContext =
      activeGuide && isGuideRelevantToQuery(activeGuide, text)
        ? buildGuideContext(activeGuide, activeGuideStep, text)
        : null;
    const guide = meta.guide || activeGuideContext || defaultClinicalGuide;
    if (guide?.id) {
      setActiveGuideId(guide.id);
      if (typeof meta.stepIndex === "number") {
        setActiveGuideStep(meta.stepIndex);
      }
    } else if (activeGuide && !meta.guide) {
      setActiveGuideId("");
      setActiveGuideStep(0);
    }
    setMessages((old) => [...old, { from: "user", text }]);
    setInput("");
    setOpen(true);
    setThinking(true);
    try { await loadSemanticData(); } catch { /* sin dataset: responde con lo local */ }

    const routeMode = getNlpRouteMode();
    const localAnswer = buildAnswer(text, products, ctx, {
      routeMode,
      guide,
      assistantName: assistantLabel,
    });
    const fallbackShouldUseDuckDbNlp =
      localAnswer.route === "diagnostics" ||
      inferFlow(text, localAnswer.route) === "diagnostics";
    const isBiz = isBizQuery(text);
    let routeDecision = null;
    const routeByIntent = {
      sales: 'sales_daily', stock: 'inventory', receipts: 'receipts_report',
      alerts: 'digemid', combined: 'reports', expiring: 'inventory', bestsellers: 'sales_items',
      cashsession: 'cash', sunat_docs: 'billing', birthdays: 'customers',
    };

    try {
      try {
        routeDecision = await postEuleRoute(text, guide);
      } catch (routeError) {
        routeDecision = null;
      }
      // isBiz tiene prioridad máxima — Gemini route NUNCA puede bajar una consulta de negocio a navigation/semantic
          const routeKind = isBiz
        ? "business"
        : (routeDecision?.kind === "business" ? "business"
          : (routeDecision?.kind === "clinical" || fallbackShouldUseDuckDbNlp) ? "clinical"
          : "semantic");
      const routeIntent = routeDecision?.intent || localAnswer.route;

      if (routeKind === "clinical") {
        const patientFlags = collectPatientFlagsFromText(text);
        const nlpPayload = await postDiagnosticNlpFromEule(text, patientFlags, routeMode, true);
        const answer = buildDuckDbNlpAnswer(
          text,
          nlpPayload,
          products,
          localAnswer,
          assistantLabel,
        );
        setMessages((old) => [...old, { from: "bot", ...answer }]);
      } else if (routeKind === "business") {
        // ── Business / system query → /api/eule/ask (Gemini + Postgres) ────
        const bizResult = await postEuleAsk(text, guide);
        if (bizResult?.intent === 'nav') {
          // Fallback to local if server says navigation
          setMessages((old) => [...old, { from: "bot", ...localAnswer }]);
        } else {
          const intentLabels = {
            sales: 'ventas del día', stock: 'stock bajo mínimo', receipts: 'recetas médicas',
            alerts: 'alertas DIGEMID', combined: 'resumen del día', bestsellers: 'productos más vendidos',
            expiring: 'productos por vencer', cashsession: 'estado de caja',
            sunat_docs: 'documentos SUNAT', birthdays: 'cumpleaños de clientes',
          };
          const intentIcons = {
            sales: '💰', stock: '📦', receipts: '📋', alerts: '🚨', combined: '📊',
            expiring: '⏰', cashsession: '🏧', sunat_docs: '📤', birthdays: '🎂', bestsellers: '🏆',
          };
          const intent = bizResult?.intent || 'combined';
          setMessages((old) => [...old, {
            from: "bot",
            title: (intentIcons[intent] || '📊') + ' ' + (intentLabels[intent] || 'Reporte'),
            text: bizResult?.text || bizResult?.summary || 'Datos obtenidos.',
            summary: bizResult?.summary,
            chart: bizResult?.chart,
            tags: [intent, 'IA'],
            route: routeByIntent[intent] || bizResult?.route || 'reports',
            primaryLabel: 'Ver reporte completo',
            actions: bizResult?.actions || [],
            reportCards: bizResult?.report_cards || [],
            decision: bizResult?.decision || routeDecision || null,
          }]);
        }
      } else {
        // ── Comando / semántica local / navegación ──────────────────────────
        await new Promise((resolve) => setTimeout(resolve, 280));
        setMessages((old) => [
          ...old,
          {
            from: "bot",
            ...localAnswer,
            tags: [...new Set([...(localAnswer.tags || []), routeDecision?.kind || "semantic"])],
            route: routeDecision?.route || routeIntent || localAnswer.route,
            reportCards:
              routeDecision?.route === "reports"
                ? getReportCards(text, 200)
                : localAnswer.reportCards || [],
          },
        ]);
      }
    } catch (error) {
      const fallbackRoute =
        (isBiz && routeDecision?.intent && routeByIntent[routeDecision.intent]) ||
        routeDecision?.route ||
        localAnswer.route ||
        'reports';
      setMessages((old) => [
        ...old,
        {
          from: "bot",
          ...localAnswer,
          title: isBiz ? `${assistantLabel} — datos sin IA` : `${assistantLabel} usó modo local`,
          text: isBiz
            ? `No pude conectar con Gemini ahora (${error.message}). Abre el reporte manualmente.`
            : `No pude consultar la base sanitaria (${error.message}). Valida con Q.F.`,
          tags: [...new Set([...(localAnswer.tags || []), "modo local"])],
          posProduct: null, posProductLabel: null,
          route: fallbackRoute,
          primaryLabel: isBiz ? "Ver reporte completo" : (localAnswer.primaryLabel || undefined),
        },
      ]);
    } finally {
      setThinking(false);
    }
  };

  if (hidden) {
    const hiddenContent = (
      <button
        type="button"
        className="edge-ai-restore-tab"
        onClick={() => setHidden(false)}
        title={`Mostrar asistente ${assistantLabel}`}
        aria-label={`Mostrar asistente ${assistantLabel}`}
      >
        {assistantLabel}
      </button>
    );
    return typeof document !== "undefined"
      ? createPortal(hiddenContent, document.body)
      : hiddenContent;
  }

  const content = (
    <>
      <div className={`edge-ai-dock ${safeDock ? "is-safe-dock" : ""}`}>
        <button
          type="button"
          className={`edge-ai-fab eule-fab ${safeDock ? "is-compact" : ""} ${lowStock.length ? "has-stock-alert" : ""}`}
          onClick={() => setOpen((v) => !v)}
          title={
            safeDock
              ? "PJG Farma - modo compacto para no tapar botones"
              : "PJG Farma"
          }
          aria-label={`Abrir asistente ${assistantLabel}`}
        >
          <span className="edge-ai-fab-img eule-mascot-fab" style={{ background: `${mascotInfo.color}22` }}><MascotSVG size={36} /></span>
          <span>{assistantLabel}</span>
          {lowStock.length ? (
            <b className="edge-ai-stock-dot">{lowStock.length}</b>
          ) : null}
        </button>
        <button
          type="button"
          className="edge-ai-hide"
          onClick={() => setHidden(true)}
          title={`Ocultar ${assistantLabel} en esta pantalla`}
          aria-label={`Ocultar ${assistantLabel}`}
        >
          ×
        </button>
      </div>
      {open && (
        <>
          {expanded && (
            <div
              style={{
                position: 'fixed', inset: 0, background: 'rgba(0,0,0,.45)',
                zIndex: 80, backdropFilter: 'blur(2px)',
              }}
              onClick={() => setExpanded(false)}
            />
          )}
        <aside
          className={`edge-ai-panel ${safeDock ? "is-safe-dock" : ""} ${expanded ? "is-expanded" : ""} ${verticalAssistant.chatSkin ? `eule-skin-${verticalAssistant.chatSkin}` : ""}`}
          aria-label="Chatbot PJG Farma"
        >
          <header className="edge-ai-head eule-chat-head">
            <span className="eule-chat-head-avatar" style={{ background: `${mascotInfo.color}22` }}><MascotSVG size={38} /></span>
            <div>
              <strong>PJG Farma · {assistantLabel}</strong>
              <small>
                {stats.diagnoses.toLocaleString("es-PE")} casos ·{" "}
                {isCashOpen(ctx) ? "caja abierta" : "caja cerrada"}
              </small>
            </div>
            <div className="edge-head-actions">
              <button
                type="button"
                onClick={() => setShowGuides(g => !g)}
                title="Guías paso a paso"
                style={{ fontSize: 14 }}
              >
                📚
              </button>
              <button
                type="button"
                onClick={() => { setMessages([]); setActiveGuideId(""); }}
                title="Nueva conversación"
              >
                ↺
              </button>
              <button
                type="button"
                onClick={() => setExpanded(e => !e)}
                title={expanded ? "Reducir" : "Expandir"}
                style={{ fontSize: 15 }}
              >
                {expanded ? '⊡' : '⤢'}
              </button>
              <button type="button" onClick={() => { setOpen(false); setExpanded(false); }}>
                ×
              </button>
            </div>
          </header>

          {/* Guide picker overlay */}
          {showGuides && (
            <div className="eule-guides-overlay">
              <div className="eule-guides-overlay-head">
                <strong>Guías paso a paso</strong>
                <button type="button" onClick={() => setShowGuides(false)}>×</button>
              </div>
              <div className="eule-guide-grid">
                {EULE_GUIDED_FLOWS.map((flow) => {
                  const isActive = activeGuide?.id === flow.id;
                  return (
                    <article key={flow.id} className={`eule-guide-card ${isActive ? "is-active" : ""}`}>
                      <div className="eule-guide-card-head">
                        <div>
                          <strong>{flow.title}</strong>
                          <small>{flow.description}</small>
                        </div>
                        <span>{flow.badge}</span>
                      </div>
                      <div className="eule-guide-actions">
                        <button
                          type="button"
                          className="edge-route"
                          onClick={() => {
                            setActiveGuideId(flow.id);
                            setActiveGuideStep(0);
                            setShowGuides(false);
                            send(flow.opener, { guide: buildGuideContext(flow, 0, flow.opener), stepIndex: 0 });
                          }}
                        >
                          Iniciar guía
                        </button>
                        {flow.followUps.slice(0, 2).map((step, idx) => (
                          <button
                            key={step}
                            type="button"
                            className="edge-route secondary"
                            onClick={() => {
                              setActiveGuideId(flow.id);
                              setActiveGuideStep(idx + 1);
                              setShowGuides(false);
                              send(step, { guide: buildGuideContext(flow, idx + 1, step), stepIndex: idx + 1 });
                            }}
                          >
                            {step}
                          </button>
                        ))}
                      </div>
                    </article>
                  );
                })}
              </div>
            </div>
          )}

          {/* Active guide bar — solo se muestra cuando hay conversación */}
          {activeGuide && messages.length > 0 && (
            <div className="eule-active-guide-bar">
              <span>{activeGuide.badge} Guía: {activeGuide.title}</span>
              <button type="button" onClick={() => setActiveGuideId("")}>×</button>
            </div>
          )}
          <div className="edge-ai-messages">
            {messages.length === 0 && (
              <div className="eule-wa-welcome">
                <span className="eule-wa-avatar" style={{ background: `${mascotInfo.color}22` }}><MascotSVG size={44} /></span>
                <div className="eule-wa-greeting">
                  <strong>¡Hola! Soy {assistantLabel}</strong>
                  <span>{verticalAssistant.greeting || 'Tu asistente de PJG Farma. ¿En qué te puedo ayudar hoy?'}</span>
                </div>
              <div className="eule-wa-menu">
                  {quickReplies.map((r) => (
                    <button
                      key={r.label}
                      type="button"
                      className="eule-wa-menu-item"
                      onClick={() => {
                        const guide = r.guideId ? getGuideById(r.guideId) : null;
                        send(
                          r.query,
                          guide ? { guide: buildGuideContext(guide, 0, guide.opener || r.query), stepIndex: 0 } : {},
                        );
                      }}
                    >
                      <span className="eule-wa-menu-icon">{r.icon}</span>
                      <span>{r.label}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}
            {messages.map((m, i) => {
              const reportCards = Array.isArray(m.reportCards) ? m.reportCards : [];
              const steps = Array.isArray(m.steps) ? m.steps : [];
              const tags = Array.isArray(m.tags) ? m.tags : [];
              const actions = Array.isArray(m.actions) ? m.actions : [];
              const isClinicalCard =
                m.route === "diagnostics" ||
                tags.some((t) => ["base sanitaria", "tamizaje obligatorio", "tamizaje"].includes(String(t))) ||
                String(m.title || "").toLowerCase().includes("tamizaje");
              const isRich = !!(m.chart || m.route || steps.length || m.secondaryRoute || reportCards.length);
              return (
                <div key={i} className={`eule-msg-row ${m.from}`}>
                  {m.from === 'bot' && !isRich && (
                    <div className="eule-msg-avatar">{mascotInfo.emoji || '🦉'}</div>
                  )}
                  <div className={`edge-msg ${m.from} ${isRich ? 'is-rich' : 'is-bubble'}`}>
                    {m.title && <strong>{m.title}</strong>}
                    {m.text && <p>{m.text}</p>}
                    {m.chart && <MiniChart chart={m.chart} />}
                    {m.summary && m.summary !== m.text && (
                      <div style={{ fontSize: 11, opacity: .7, marginTop: 5, fontStyle: 'italic' }}>{m.summary}</div>
                    )}
                    {steps.length ? (
                      isClinicalCard ? (
                        <div className="eule-step-chips">
                          {steps.map((s, idx) => (
                            <button
                              key={`${idx}-${s}`}
                              type="button"
                            className="eule-step-chip"
                            onClick={() => {
                                const guide =
                                  activeGuide?.route === "diagnostics"
                                    ? activeGuide
                                    : getGuideById("consulta_sintoma");
                                send(s, { guide: buildGuideContext(guide, idx + 1, s), stepIndex: idx + 1 });
                              }}
                              disabled={thinking}
                            >
                              {s}
                            </button>
                          ))}
                        </div>
                      ) : (
                        <ol className="edge-steps">
                          {steps.map((s, idx) => <li key={`${idx}-${s}`}>{s}</li>)}
                        </ol>
                      )
                    ) : null}
                    {reportCards.length > 0 ? (
                      <div className="eule-report-gallery">
                        <div className="eule-report-gallery-head">
                          <strong>{reportCards.length >= 200 ? "200 reportes e ideas" : `Reportes sugeridos (${reportCards.length})`}</strong>
                          <small>Tarjetas accionables para abrir vistas o exportar rápido.</small>
                        </div>
                        <div className="eule-report-grid">
                          {reportCards.slice(0, 24).map((card) => (
                            <button
                              key={card.id}
                              type="button"
                              className="eule-report-card"
                              onClick={() => goRoute(card.route || "reports", card.title)}
                              title={card.description}
                            >
                              <span className="eule-report-badge">{card.badge || "Reporte"}</span>
                              <strong>{card.title}</strong>
                              <small>{card.description}</small>
                            </button>
                          ))}
                        </div>
                        {reportCards.length > 24 && (
                          <div className="eule-report-more">
                            + {reportCards.length - 24} ideas más disponibles en el catálogo.
                          </div>
                        )}
                      </div>
                    ) : null}
                    {isRich && tags.length ? (
                      <div className="edge-tags">
                        {tags.map((t) => <span key={t}>{String(t).replaceAll("_", " ")}</span>)}
                      </div>
                    ) : null}
                    {actions.length > 0 && (
                      <div className="edge-actions">
                        {actions.slice(0, 6).map((action, idx) => (
                          <button
                            key={`${action.label || action.route || idx}`}
                            className="edge-route secondary"
                            onClick={() => {
                              if (action.url) {
                                window.open(action.url, "_blank", "noopener,noreferrer");
                                return;
                              }
                              if (action.route) {
                                goRoute(action.route, m.title, action.payload || {});
                              }
                            }}
                          >
                            {action.label || action.title || action.route || "Abrir"}
                          </button>
                        ))}
                      </div>
                    )}
                    {(m.route || m.secondaryRoute) && (
                      <div className="edge-actions">
                        {m.posProduct && isCashOpen(ctx) && (
                          <button
                            className="edge-route edge-route-pos-inject"
                            onClick={() => goRouteThenAddProduct("pos", m.posProduct, m.title)}
                            title={`Ir al POS y agregar ${m.posProductLabel} al carrito`}
                          >
                            🛒 Vender {m.posProductLabel}
                          </button>
                        )}
                        {m.route && !(m.posProduct && isCashOpen(ctx) && m.route === "pos") && (
                          <button
                            className="edge-route"
                            onClick={() => goRoute(m.route, m.title, {
                              openCatalogCreate: m.openCatalogCreate,
                              caseQuery: m.caseQuery || m.text,
                            })}
                          >
                            {m.primaryLabel || `Abrir ${routeMap[m.route] || m.route}`}
                          </button>
                        )}
                        {m.secondaryRoute && (
                          <button
                            className="edge-route secondary"
                            onClick={() => goRoute(m.secondaryRoute, m.title)}
                          >
                            {m.secondaryLabel || `Abrir ${routeMap[m.secondaryRoute] || m.secondaryRoute}`}
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
            {thinking && (
              <div className="eule-msg-row bot">
                <div className="eule-msg-avatar">{mascotInfo.emoji || '🦉'}</div>
                <div className="edge-msg bot is-bubble">
                  <div className="eule-thinking">
                    <span className="eule-dot" /><span className="eule-dot" /><span className="eule-dot" />
                  </div>
                </div>
              </div>
            )}
            <div ref={messagesEndRef} />
          </div>
          {messages.length > 0 && (
            <div className="eule-wa-chips" aria-label="Accesos rápidos">
              {quickReplies.map((r) => (
                <button
                  key={r.label}
                  type="button"
                  className="eule-wa-chip"
                  onClick={() => {
                    const guide = r.guideId ? getGuideById(r.guideId) : null;
                    send(
                      r.query,
                      guide ? { guide: buildGuideContext(guide, 0, guide.opener || r.query), stepIndex: 0 } : {},
                    );
                  }}
                  disabled={thinking}
                >
                  {r.icon} {r.label}
                </button>
              ))}
            </div>
          )}
          <form
            className="edge-ai-input"
            onSubmit={(e) => {
              e.preventDefault();
              send();
            }}
          >
            <input
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder="Ej.: cuánto vendí hoy, stock bajo, cliente con fiebre..."
              disabled={thinking}
            />
            <button disabled={thinking} aria-label="Enviar">
              {thinking
                ? <span style={{ fontSize: 11, fontWeight: 900, letterSpacing: 2 }}>···</span>
                : <svg width="17" height="17" viewBox="0 0 20 20" fill="currentColor"><path d="M2.5 17.5l15-7.5-15-7.5v5.5l11 2-11 2z"/></svg>
              }
            </button>
          </form>
        </aside>
        </>
      )}
    </>
  );

  return typeof document !== "undefined" ? createPortal(content, document.body) : content;
}
