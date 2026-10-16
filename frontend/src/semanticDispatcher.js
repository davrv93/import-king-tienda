const STOPWORDS = new Set([
  'para','porque','por','que','con','sin','una','uno','unos','unas','los','las','del','de','el','la','en','al','se','me','mi','mis','tu','sus','es','son','hay','tiene','tienes','tengo','quiero','quisiera','necesito','puedo','puede','podria','podrias','tomar','comprar','dame','deme','porfa','favor','consulta','producto','productos','medicamento','medicamentos','pastilla','pastillas','jarabe','crema','tableta','tabletas','capsula','capsulas','ampolla','ampollas','gotas','mg','ml','mcg','g','gr','ui','iu','un','la','lo','le','les','nos','este','esta','esto','ese','esa','ahi','aqui','alli','mas','menos'
]);

const INTENT_KEYWORDS = {
  stock_producto: ['stock','tienes','tienen','hay','queda','quedan','disponible','disponibles','inventario','existencia','existencias','lote','venden','habra','hay en tienda'],
  precio_producto: ['precio','cuesta','costo','coste','valor','barato','barata','oferta','promocion','promo','descuento','a cuanto','cuanto esta','cuanto sale','soles','s/'],
  receta_producto: ['receta','prescripcion','prescripción','orden medica','orden médica','sin receta','con receta','requiere receta','piden receta','controlado','receta especial','retenida'],
  generico_producto: ['generico','genérico','dci','equivalente','alternativa','marca','similar','mismo compuesto','principio activo'],
  presentacion_producto: ['presentacion','presentación','frasco','blister','blíster','tira','unidad','caja','jarabe','gotas','suspension','crema','gel','sobres','inyectable'],
  dosis_producto: ['dosis','cuanto tomar','cada cuanto','como tomar','cómo tomar','posologia','posología','cada horas','antes de comer','despues de comer'],
  consulta_sintoma: ['dolor','fiebre','tos','gripe','resfrio','diarrea','alergia','gastritis','hongos','ardor','orinar','cistitis','infeccion urinaria','que puedo tomar','me duele','malestar','picazon','ronchas','garganta','muela','mocos','nauseas'],
  derivacion_sanitaria: ['urgencia','derivar','doctor','médico','medico','emergencia','alarma','sangre','dificultad respirar','dolor pecho','embarazada','bebe menor','convulsion'],
  stock_temporada: ['temporada','stock recomendado','reponer','comprar stock','demanda','campana','campaña','verano','invierno','dengue','friaje'],
  pago_digital: ['yape','yapé','plin','plín','qr','pago movil','pago móvil','billetera digital','transferencia'],
  pago_tarjeta: ['tarjeta','pos','voucher','visa','mastercard','debito','credito','izipay','niubiz'],
  delivery_consulta: ['delivery','envio','envío','domicilio','reparto','motorizado','courier','mandar','enviar'],
  delivery_tiempo: ['demora','tiempo','motorizado','ruta','cuanto tarda','seguimiento','tracking'],
  delivery_pago: ['contraentrega','pago delivery','pago al recibir','efectivo delivery'],
  comprobante_boleta: ['boleta','ticket','comprobante','dni'],
  comprobante_factura: ['factura','ruc','razon social','razón social'],
  cambio_devolucion: ['cambio','devolucion','devolución','garantia','garantía','anular','reembolso'],
  derivar_qf: ['qf','quimico farmaceutico','químico farmacéutico','farmaceutico','farmacéutico','doctor de farmacia'],
  receta_digital: ['receta digital','whatsapp','wsp','foto receta','pdf receta','imagen receta'],
  cadena_frio: ['cadena','frio','frío','cadena frio','cadena de frio','cadena de frío','refrigerado','refrigeración','insulina','vacuna','conservadora','cooler'],
  venta_unidad: ['unidad','blister','blíster','tira','fraccionado','suelto','por pastilla','por unidad'],
  precio_digemid: ['digemid','observatorio','precio digemid','observatorio de precios'],
  formato_limpieza: ['limpieza','desinfeccion','desinfección','aseo','anaqueles','checklist limpieza','formato limpieza'],
  formato_temperatura: ['temperatura','humedad','termohigrometro','termohigrómetro','registro ambiental','control ambiental'],
  cierre_caja: ['cerrar caja','cierre caja','cuadre','arqueo','cierre ciego','reporte cierre'],
  compra_lote: ['compra','compras','recepcion','recepción','mercaderia','mercadería','proveedor','factura proveedor','crear lote'],
  analitica_heatmap: ['heatmap','mapa de calor','estacionalidad','producto por mes','que comprar','comprar stock'],
  bloqueo_vencido: ['vencido','vencimiento','bloquear lote','retirar lote','producto vencido']
};

const COMMON_TERMS = [
  'dolor de cabeza','dolor garganta','dolor de garganta','dolor barriga','dolor de barriga','dolor muela','dolor de muela','me arde al orinar','infeccion urinaria','cadena de frio','sin receta','con receta','precio paracetamol','stock paracetamol','amoxicilina clavulanico','pastilla del dia siguiente','presion alta','azucar alta','nariz tapada','tos con flema','tos seca','pie de atleta','hongos vaginales','venta por unidad','pago con yape','pago con plin','boleta electronica','factura electronica','formato limpieza','temperatura humedad','cerrar caja','registrar compra','producto falsificado','heatmap ventas'
];

const cache = new WeakMap();

function asText(value) {
  return String(value || '');
}

export function normalizeText(value) {
  let text = asText(value);

  text = text
    .replace(/[\u2018\u2019\u201A\u201B]/g, "'")
    .replace(/[\u201C\u201D\u201E\u201F]/g, '"')
    .replace(/[\u2013\u2014\u2212]/g, '-')
    .replace(/[\u00B5\u03BC]/g, 'u')
    .replace(/[\u00B0\u00BA\u00AA]/g, ' ')
    .replace(/&/g, ' y ')
    .replace(/@/g, 'a')
    .replace(/\+/g, ' mas ')
    .replace(/\b(s\s*\/\s*\.?|soles?)\b/gi, ' soles ')
    .replace(/\bwhats\s*app\b/gi, ' whatsapp ')
    .replace(/\bw\s*sp\b/gi, ' wsp ')
    .replace(/\bx\s*q\b/gi, ' porque ')
    .replace(/\bp\s*q\b/gi, ' porque ')
    .replace(/\bq\b/gi, ' que ')
    .replace(/\btmb\b/gi, ' tambien ')
    .replace(/\bxfa\b/gi, ' por favor ')
    .replace(/\bxfavor\b/gi, ' por favor ');

  text = text.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  text = text
    .replace(/[^a-z0-9\s/.,;:_()\[\]{}#*!?\-]/g, ' ')
    .replace(/[\/.,;:_()\[\]{}#*!?\-]+/g, ' ')
    .replace(/([a-z])([0-9])/g, '$1 $2')
    .replace(/([0-9])([a-z])/g, '$1 $2')
    .replace(/\s+/g, ' ')
    .trim();

  return text;
}

export function compactText(value) {
  return normalizeText(value).replace(/[^a-z0-9]/g, '');
}

function tokenize(value) {
  return normalizeText(value)
    .split(/\s+/)
    .filter(token => token.length > 1 && !STOPWORDS.has(token));
}

function unique(values) {
  return [...new Set((values || []).filter(Boolean))];
}

function compactOfNormalized(value) {
  return asText(value).replace(/[^a-z0-9]/g, '');
}

function getSynonymForms(data) {
  const rows = [];
  Object.entries(data?.synonyms || {}).forEach(([canonical, variants]) => {
    const forms = unique([canonical, ...(variants || [])]);
    rows.push({ canonical, forms });
  });
  return rows;
}

export function findSynonymMatches(text, data) {
  const normalized = normalizeText(text);
  const compact = compactText(text);
  const matches = [];

  getSynonymForms(data).forEach(row => {
    const hitForms = [];
    row.forms.forEach(form => {
      const nf = normalizeText(form);
      const cf = compactText(form);
      if (!nf || nf.length < 2) return;
      if (normalized.includes(nf) || (cf.length >= 4 && compact.includes(cf))) {
        hitForms.push(form);
      }
    });
    if (hitForms.length) {
      matches.push({ canonical: row.canonical, variants: unique(hitForms) });
    }
  });

  return matches;
}

function expandWithSynonyms(text, data) {
  const extra = [];
  findSynonymMatches(text, data).forEach(match => {
    extra.push(match.canonical, ...(data?.synonyms?.[match.canonical] || []));
  });
  return `${text} ${extra.join(' ')}`;
}

function itemSearchText(item) {
  return [
    item.query,
    item.answer,
    item.category,
    item.intent,
    item.module,
    item.product,
    item.productId,
    item.active,
    item.saleCondition,
    ...(item.tags || [])
  ].filter(Boolean).join(' ');
}

function productSearchText(product) {
  return [
    product.name,
    product.id,
    product.active,
    product.category,
    product.presentation,
    product.sale,
    product.manufacturer,
    product.registryHolder,
    product.therapeuticGroup,
    product.sanitaryRegistry || product.rs,
    product.digemidCode || product.digemid_code,
    product.igvCondition || product.igv_condition,
    ...(product.aliases || [])
  ].filter(Boolean).join(' ');
}

function addDictionaryTerm(map, value, source = 'general') {
  const normalized = normalizeText(value);
  const compact = compactOfNormalized(normalized);
  if (!normalized || compact.length < 3) return;
  if (!map.has(compact)) {
    map.set(compact, { term: normalized, compact, source, tokens: tokenize(normalized) });
  }
}

function buildDictionary(data) {
  const map = new Map();
  COMMON_TERMS.forEach(term => addDictionaryTerm(map, term, 'common'));

  Object.entries(INTENT_KEYWORDS).forEach(([intent, words]) => {
    addDictionaryTerm(map, intent.replaceAll('_', ' '), 'intent');
    words.forEach(word => addDictionaryTerm(map, word, 'intent'));
  });

  getSynonymForms(data).forEach(row => {
    addDictionaryTerm(map, row.canonical, 'synonym');
    row.forms.forEach(form => addDictionaryTerm(map, form, 'synonym'));
  });

  (data?.products || []).forEach(product => {
    addDictionaryTerm(map, product.name, 'product');
    addDictionaryTerm(map, product.active, 'product');
    addDictionaryTerm(map, product.id, 'product');
    (product.aliases || []).forEach(alias => addDictionaryTerm(map, alias, 'product'));
  });

  (data?.queries || []).forEach(item => {
    addDictionaryTerm(map, item.product, 'queryProduct');
    addDictionaryTerm(map, item.active, 'queryProduct');
    (item.tags || []).forEach(tag => addDictionaryTerm(map, tag, 'queryTag'));
  });

  return Array.from(map.values())
    .filter(row => row.tokens.length || row.compact.length >= 4)
    .sort((a, b) => b.compact.length - a.compact.length || a.term.localeCompare(b.term, 'es'));
}

function segmentCompactQuery(text, dictionary) {
  const compact = compactText(text);
  if (compact.length < 7 || !dictionary?.length) return [];

  const hits = [];
  const occupied = new Array(compact.length).fill(false);

  dictionary.forEach(row => {
    if (row.compact.length < 4) return;
    let idx = compact.indexOf(row.compact);
    while (idx >= 0) {
      const end = idx + row.compact.length;
      const overlaps = occupied.slice(idx, end).some(Boolean);
      if (!overlaps) {
        for (let i = idx; i < end; i += 1) occupied[i] = true;
        hits.push({ ...row, start: idx, end });
        break;
      }
      idx = compact.indexOf(row.compact, idx + 1);
    }
  });

  return hits.sort((a, b) => a.start - b.start || b.compact.length - a.compact.length).slice(0, 12);
}

function prepare(data) {
  if (cache.has(data)) return cache.get(data);

  const dictionary = buildDictionary(data);
  const prepared = {
    dictionary,
    queries: (data?.queries || []).map(item => {
      const text = itemSearchText(item);
      const expanded = expandWithSynonyms(text, data);
      const normalized = normalizeText(text);
      return {
        item,
        normalized,
        compact: compactOfNormalized(normalized),
        tokens: unique(tokenize(expanded))
      };
    }),
    products: (data?.products || []).map(product => {
      const text = productSearchText(product);
      const expanded = expandWithSynonyms(text, data);
      const normalized = normalizeText(text);
      return {
        product,
        normalized,
        compact: compactOfNormalized(normalized),
        tokens: unique(tokenize(expanded))
      };
    }),
    contextLabels: Object.fromEntries((data?.contexts || []).map(c => [c.id, c.label])),
    intentLabels: Object.fromEntries((data?.intents || []).map(i => [i.id, i.label]))
  };

  cache.set(data, prepared);
  return prepared;
}

function levenshteinDistance(a, b, maxDistance = 2) {
  if (a === b) return 0;
  if (Math.abs(a.length - b.length) > maxDistance) return maxDistance + 1;

  const prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  const curr = new Array(b.length + 1);

  for (let i = 1; i <= a.length; i += 1) {
    curr[0] = i;
    let rowMin = curr[0];
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(curr[j - 1] + 1, prev[j] + 1, prev[j - 1] + cost);
      rowMin = Math.min(rowMin, curr[j]);
    }
    if (rowMin > maxDistance) return maxDistance + 1;
    for (let j = 0; j <= b.length; j += 1) prev[j] = curr[j];
  }

  return prev[b.length];
}

function hasFuzzyToken(token, docTokenSet, docTokens) {
  if (docTokenSet.has(token)) return true;
  if (token.length < 4) return false;

  return docTokens.some(candidate => {
    if (candidate.length < 4) return false;
    if (candidate.startsWith(token) || token.startsWith(candidate)) return true;
    const maxDistance = token.length >= 8 && candidate.length >= 8 ? 2 : 1;
    return levenshteinDistance(token, candidate, maxDistance) <= maxDistance;
  });
}

function tokenScore(queryTokens, docTokens) {
  if (!queryTokens.length || !docTokens.length) return 0;
  const docSet = new Set(docTokens);
  let weightedHits = 0;
  let possible = 0;

  unique(queryTokens).forEach(token => {
    const weight = token.length >= 8 ? 1.35 : token.length >= 5 ? 1.0 : 0.72;
    possible += weight;
    if (hasFuzzyToken(token, docSet, docTokens)) weightedHits += weight;
  });

  return possible ? weightedHits / possible : 0;
}

function phraseScore(normalizedQuery, normalizedDoc, compactQuery = '', compactDoc = '') {
  if (!normalizedQuery || !normalizedDoc) return 0;
  if (normalizedDoc.includes(normalizedQuery)) return 0.35;
  if (compactQuery.length >= 6 && compactDoc.includes(compactQuery)) return 0.32;

  const parts = normalizedQuery.split(' ').filter(p => p.length > 3);
  const bigrams = [];
  for (let i = 0; i < parts.length - 1; i += 1) bigrams.push(`${parts[i]} ${parts[i + 1]}`);
  if (bigrams.some(bg => normalizedDoc.includes(bg))) return 0.18;

  return 0;
}

function compactSegmentScore(segments, compactDoc) {
  if (!segments?.length || !compactDoc) return 0;
  let hits = 0;
  let possible = 0;
  segments.forEach(seg => {
    const weight = seg.compact.length >= 8 ? 1.25 : 1;
    possible += weight;
    if (compactDoc.includes(seg.compact)) hits += weight;
  });
  return possible ? Math.min(0.28, (hits / possible) * 0.28) : 0;
}

function textHasTerm(normalizedQuery, compactQuery, term) {
  const nf = normalizeText(term);
  const cf = compactText(term);
  if (!nf || nf.length < 2) return false;
  return normalizedQuery.includes(nf) || (cf.length >= 4 && compactQuery.includes(cf));
}

export function detectIntentHits(query) {
  const normalizedQuery = normalizeText(query);
  const compactQuery = compactText(query);
  const hits = [];

  Object.entries(INTENT_KEYWORDS).forEach(([intent, words]) => {
    const matched = words.filter(word => textHasTerm(normalizedQuery, compactQuery, word));
    if (matched.length) hits.push({ intent, matched: unique(matched) });
  });

  return hits;
}

function keywordIntentBoost(queryAnalysis, item) {
  let boost = 0;
  queryAnalysis.intentHits.forEach(hit => {
    if (item.intent === hit.intent) boost += 0.36;
    if (hit.intent === 'precio_producto' && item.module === 'pos') boost += 0.08;
    if (hit.intent === 'stock_producto' && item.module === 'inventory') boost += 0.08;
    if (hit.intent === 'receta_producto' && (item.category === 'regulatorio' || item.requiresPrescription)) boost += 0.10;
    if (hit.intent === 'consulta_sintoma' && item.category === 'sintoma') boost += 0.10;
  });
  return boost;
}

function productAffinityBoost(queryAnalysis, itemOrProduct) {
  const terms = [
    itemOrProduct.product,
    itemOrProduct.name,
    itemOrProduct.active,
    itemOrProduct.productId,
    itemOrProduct.id,
    ...(itemOrProduct.tags || []),
    ...(itemOrProduct.aliases || [])
  ].filter(Boolean);

  let best = 0;
  terms.forEach(term => {
    const normalized = normalizeText(term);
    const compact = compactOfNormalized(normalized);
    if (!normalized || compact.length < 3) return;
    if (queryAnalysis.normalized.includes(normalized)) best = Math.max(best, 0.22);
    if (compact.length >= 4 && queryAnalysis.compact.includes(compact)) best = Math.max(best, compact.length >= 8 ? 0.25 : 0.14);
    const termTokens = tokenize(normalized);
    const common = termTokens.filter(t => queryAnalysis.tokens.includes(t)).length;
    if (common && termTokens.length) best = Math.max(best, Math.min(0.18, common / termTokens.length * 0.18));
  });
  return best;
}

function contextMatches(item, context) {
  if (!context || context === 'all') return true;
  return item.category === context || item.intent === context || item.module === context || item.saleCondition === context;
}

function decorateResult(item, score, prepared) {
  return {
    ...item,
    score: Math.max(0, Math.min(1, score)),
    categoryLabel: prepared.contextLabels[item.category] || item.category,
    intentLabel: prepared.intentLabels[item.intent] || item.intent,
    route: item.module || 'reports'
  };
}

function buildQueryAnalysis(query, data) {
  const prepared = data ? prepare(data) : null;
  const raw = asText(query);
  const normalized = normalizeText(raw);
  const compact = compactOfNormalized(normalized);
  const synonymMatches = findSynonymMatches(raw, data);
  const expandedQuery = expandWithSynonyms(raw, data);
  const compactSegments = prepared ? segmentCompactQuery(raw, prepared.dictionary) : [];
  const segmentText = compactSegments.map(seg => seg.term).join(' ');
  const tokens = unique([...tokenize(expandedQuery), ...tokenize(segmentText)]);

  return {
    raw,
    normalized,
    compact,
    expanded: normalizeText(`${expandedQuery} ${segmentText}`),
    tokens,
    synonymMatches,
    intentHits: detectIntentHits(raw),
    compactSegments
  };
}

export function analyzeSemanticInput(query, { data } = {}) {
  const analysis = buildQueryAnalysis(query, data);
  const raw = analysis.raw;
  const rawNoAccents = raw.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  const specialChars = unique((rawNoAccents.match(/[^A-Za-z0-9\s]/g) || []));
  const hasAccentMarks = /[\u0300-\u036f]/.test(raw.normalize('NFD'));
  const hasUppercase = raw !== raw.toLocaleLowerCase('es-PE') && /[A-Z\u00C0-\u00DE]/.test(raw);
  const hasLowercase = raw !== raw.toLocaleUpperCase('es-PE') && /[a-z\u00DF-\u00FF]/.test(raw);
  const noVisibleSpaces = raw.trim().length >= 8 && !/\s/.test(raw.trim());
  const attachedNumbers = /[A-Za-z\u00C0-\u00FF][0-9]|[0-9][A-Za-z\u00C0-\u00FF]/.test(raw);

  const flags = {
    caseInsensitive: true,
    accentInsensitive: true,
    specialCharsIgnored: specialChars.length > 0,
    noSpacesDetected: noVisibleSpaces,
    noSpacesSegmented: noVisibleSpaces && analysis.compactSegments.length > 0,
    attachedUnitsDetected: attachedNumbers,
    uppercaseDetected: hasUppercase,
    lowercaseDetected: hasLowercase,
    accentMarksDetected: hasAccentMarks,
    specialChars
  };

  const notes = [];
  if (hasUppercase || hasLowercase) notes.push('Mayusculas/minusculas neutralizadas');
  if (hasAccentMarks) notes.push('Acentos normalizados');
  if (specialChars.length) notes.push('Caracteres especiales ignorados para el matching');
  if (attachedNumbers) notes.push('Numeros y unidades separados automaticamente');
  if (flags.noSpacesSegmented) notes.push('Texto sin espacios segmentado con diccionario semantico');
  if (analysis.synonymMatches.length) notes.push('Sinonimos locales aplicados');
  if (!notes.length) notes.push('Entrada normalizada sin ajustes especiales');

  return {
    query: raw,
    normalized: analysis.normalized,
    compact: analysis.compact,
    tokens: analysis.tokens,
    flags,
    notes,
    synonymsMatched: analysis.synonymMatches,
    intentHits: analysis.intentHits,
    compactSegments: analysis.compactSegments.map(({ term, source }) => ({ term, source }))
  };
}

export function searchSemanticQueries(query, { data, context = 'all', limit = 8, minScore = 0.08 } = {}) {
  if (!data || !query || normalizeText(query).length < 2) return [];
  const prepared = prepare(data);
  const analysis = buildQueryAnalysis(query, data);

  return prepared.queries
    .filter(doc => contextMatches(doc.item, context))
    .map(doc => {
      const base = tokenScore(analysis.tokens, doc.tokens);
      const phrase = phraseScore(analysis.normalized, doc.normalized, analysis.compact, doc.compact);
      const compactSeg = compactSegmentScore(analysis.compactSegments, doc.compact);
      const intent = keywordIntentBoost(analysis, doc.item);
      const productBoost = productAffinityBoost(analysis, doc.item);
      const explicitIntents = analysis.intentHits.map(hit => hit.intent);
      const intentPenalty = explicitIntents.length && !explicitIntents.includes(doc.item.intent) ? -0.18 : 0;
      const productOnlyBoost = !explicitIntents.length && productBoost >= 0.1 && doc.item.intent === 'stock_producto' ? 0.26 : 0;
      const doseWithoutDosePenalty = !explicitIntents.includes('dosis_producto') && doc.item.intent === 'dosis_producto' ? -0.14 : 0;
      const riskBoost = doc.item.requiresPrescription && (textHasTerm(analysis.normalized, analysis.compact, 'receta') || textHasTerm(analysis.normalized, analysis.compact, 'controlado')) ? 0.12 : 0;
      const rankScore = (base * 0.54) + phrase + compactSeg + intent + productBoost + productOnlyBoost + riskBoost + intentPenalty + doseWithoutDosePenalty;
      return { ...decorateResult(doc.item, rankScore, prepared), _rankScore: rankScore };
    })
    .filter(result => result._rankScore >= minScore)
    .sort((a, b) => b._rankScore - a._rankScore || a.query.localeCompare(b.query, 'es'))
    .slice(0, Math.max(1, Math.min(50, limit)))
    .map(({ _rankScore, ...result }) => result);
}

export function searchSemanticProducts(query, { data, limit = 6, minScore = 0.12 } = {}) {
  if (!data || !query || normalizeText(query).length < 2) return [];
  const prepared = prepare(data);
  const analysis = buildQueryAnalysis(query, data);

  return prepared.products
    .map(doc => {
      const base = tokenScore(analysis.tokens, doc.tokens);
      const phrase = phraseScore(analysis.normalized, doc.normalized, analysis.compact, doc.compact);
      const compactSeg = compactSegmentScore(analysis.compactSegments, doc.compact);
      const productBoost = productAffinityBoost(analysis, doc.product);
      const score = (base * 0.58) + phrase + compactSeg + productBoost;
      return { ...doc.product, score: Math.max(0, Math.min(1, score)) };
    })
    .filter(product => product.score >= minScore)
    .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name, 'es'))
    .slice(0, Math.max(1, Math.min(50, limit)));
}

export function dispatchSemanticQuery(query, options = {}) {
  const results = searchSemanticQueries(query, options);
  const products = searchSemanticProducts(query, options);
  const diagnosis = analyzeSemanticInput(query, options);
  const top = results[0] || null;
  return {
    query,
    route: top?.route || 'reports',
    intent: top?.intent || null,
    confidence: top?.score || 0,
    result: top,
    results,
    products,
    diagnosis
  };
}

export function diagnoseSemanticQuery(query, options = {}) {
  const diagnosis = analyzeSemanticInput(query, options);
  const dispatch = dispatchSemanticQuery(query, options);
  return { diagnosis, dispatch };
}

export function runSemanticDiagnostics({ data, samples = [] } = {}) {
  return samples.map(sample => {
    const dispatch = dispatchSemanticQuery(sample, { data, limit: 3 });
    return {
      sample,
      normalized: dispatch.diagnosis.normalized,
      tokens: dispatch.diagnosis.tokens,
      notes: dispatch.diagnosis.notes,
      synonyms: dispatch.diagnosis.synonymsMatched.map(s => s.canonical),
      route: dispatch.route,
      intent: dispatch.intent,
      confidence: dispatch.confidence,
      top: dispatch.result?.query || null,
      products: dispatch.products.slice(0, 3).map(p => p.name)
    };
  });
}

export function getSemanticStats(data) {
  const queries = data?.queries || [];
  const products = data?.products || [];
  const byCategory = queries.reduce((acc, item) => {
    acc[item.category] = (acc[item.category] || 0) + 1;
    return acc;
  }, {});
  const synonymVariants = Object.values(data?.synonyms || {}).reduce((acc, variants) => acc + (variants || []).length, 0);

  return {
    queries: queries.length,
    products: products.length,
    contexts: data?.contexts?.length || 0,
    intents: data?.intents?.length || 0,
    synonyms: Object.keys(data?.synonyms || {}).length,
    synonymVariants,
    requiresPrescription: products.filter(p => String(p.sale || '').startsWith('receta')).length,
    saleFree: products.filter(p => String(p.sale || '').startsWith('venta_libre')).length,
    byCategory,
    diagnostics: ['case', 'accents', 'special_chars', 'attached_units', 'no_spaces', 'synonyms', 'fuzzy_typos']
  };
}
