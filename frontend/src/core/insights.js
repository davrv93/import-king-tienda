// ══════════════════════════════════════════════════════════════════════════
// Inteligencia del Inicio — de HECHOS a DECISIONES.
//
// El backend (`GET /insights/home`, InsightsController) devuelve números y
// listas. Este módulo los convierte en las frases del diseño aprobado: una
// línea por decisión, con el monto en juego y el sitio donde se resuelve.
//
// Por qué vive aquí y no en el backend: las frases cambian mucho más rápido
// que las consultas, y así son puras y testeables sin base de datos
// (src/__tests__/insights.test.js).
//
// ── REGLAS DURAS DEL DISEÑO (son la mitad del trabajo) ────────────────────
//
// 1. NADA INVENTADO. Un aviso sin dato suficiente NO APARECE: devuelve
//    `on:false` con el motivo exacto de por qué está apagado y qué le falta.
//    Cero decorativo, gráfico vacío o «0 % vs. mes anterior» = mentira.
//
// 2. Toda utilidad sale del costo del LOTE (sale_items.product_lot_id →
//    product_lots.cost), nunca de products.cost. Las ventas sin lote quedan
//    fuera y se declara cuántas (`cost_coverage`).
//
// 3. El aviso 7 («clientes que preguntaron por lo que no hay») NO ES
//    CALCULABLE: la demanda que no se atiende no deja rastro. Va siempre
//    apagado, con la etiqueta «requiere captura nueva» y la propuesta del
//    botón del POS. Nunca se dibuja como si funcionara.
//
// 4. El aviso 6 habla de UNA PERSONA REAL. Se redacta como dato («Pedro anuló
//    12 ventas este mes; el resto del equipo, 3 en promedio»), nunca como
//    veredicto, y exige 2 cajeros y 30 anulaciones antes de encenderse.
//
// ── Marcado de texto ──────────────────────────────────────────────────────
// Las frases usan `*negrita*` para lo que el ojo tiene que encontrar primero.
// La vista lo renderiza con <b>; nadie inyecta HTML.
// ══════════════════════════════════════════════════════════════════════════

/** Días de la semana como los devuelve Postgres (EXTRACT(dow): 0 = domingo). */
export const DOW_SHORT = ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb'];
export const DOW_LONG = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];
export const DOW_INITIAL = ['D', 'L', 'M', 'M', 'J', 'V', 'S'];

/** Orden de los 8 avisos en la pantalla: primero la plata parada, al final la lectura del negocio. */
export const NOTICE_ORDER = [
  'dead_stock', 'stockouts', 'supplier_savings', 'overbuy',
  'margin_gap', 'cancels', 'demand_gap', 'breakeven',
];

/**
 * Soles para titulares. El diseño escribe «S/ 2,840», no «S/ 2,840.00»: en
 * una frase, los céntimos de un monto grande son ruido. Debajo de S/ 100 sí
 * importan (un ahorro de S/ 2.50 no es «S/ 3»).
 */
export function soles(n) {
  if (n === null || n === undefined || n === '') return '—';
  const v = Number(n);
  if (!Number.isFinite(v)) return '—';
  const abs = Math.abs(v);
  const d = abs >= 100 ? 0 : 2;
  return `S/ ${v.toLocaleString('es-PE', { minimumFractionDigits: d, maximumFractionDigits: d })}`;
}

/** Entero con separador de miles. */
export function num(n) {
  if (n === null || n === undefined || n === '') return '—';
  const v = Number(n);
  if (!Number.isFinite(v)) return '—';
  return v.toLocaleString('es-PE', { maximumFractionDigits: 0 });
}

/** Porcentaje con un decimal como máximo, sin cola inútil («11 %», «2.4 %»). */
export function pct(n) {
  if (n === null || n === undefined || n === '') return '—';
  const v = Number(n);
  if (!Number.isFinite(v)) return '—';
  const r = Math.round(v * 10) / 10;
  return `${r.toLocaleString('es-PE', { maximumFractionDigits: 1 })} %`;
}

/** Hora en formato de mostrador: 8 → «8 am», 14 → «2 pm», 0 → «12 am». */
export function hora12(h) {
  const v = ((Number(h) % 24) + 24) % 24;
  const suf = v < 12 ? 'am' : 'pm';
  const base = v % 12 === 0 ? 12 : v % 12;
  return `${base} ${suf}`;
}

/** Franja hablada: (14,16) → «de 2 a 4 pm»; (8,10) → «de 8 a 10 am». */
export function franja(h0, h1) {
  const a = ((Number(h0) % 24) + 24) % 24;
  const b = ((Number(h1) % 24) + 24) % 24;
  const sufA = a < 12 ? 'am' : 'pm';
  const sufB = b < 12 ? 'am' : 'pm';
  const numA = a % 12 === 0 ? 12 : a % 12;
  const numB = b % 12 === 0 ? 12 : b % 12;
  return sufA === sufB ? `de ${numA} a ${numB} ${sufB}` : `de ${numA} ${sufA} a ${numB} ${sufB}`;
}

/** Etiqueta corta de la franja para ejes de gráfico: «08–10». */
export function franjaCorta(h0, h1) {
  const p = (h) => String(((Number(h) % 24) + 24) % 24).padStart(2, '0');
  return `${p(h0)}–${p(h1)}`;
}

/** «3 días» / «1 día», sin el «1 días» que delata que nadie leyó el texto. */
function dias(n) {
  const v = Math.round(Number(n) || 0);
  return `${num(v)} ${v === 1 ? 'día' : 'días'}`;
}

function plural(n, sing, plur) {
  return Number(n) === 1 ? sing : plur;
}

/** Ordinal corto en femenino/masculino para «tu 2.º más vendido». */
function ordinal(n) {
  const v = Number(n);
  return Number.isFinite(v) && v > 0 ? `${v}.º` : null;
}

// ── Motivos de apagado ─────────────────────────────────────────────────────

/**
 * Traduce el `gate` del backend a la frase que ve el dueño. Nunca dice «no hay
 * datos»: dice EXACTAMENTE qué falta y, cuando se puede, cuánto falta.
 */
export function gateText(gate, data) {
  if (!gate) return null;   // sin gate no está bloqueado: hoy no hay nada que reportar
  const have = Number(gate.have) || 0;
  const need = Number(gate.need) || 0;
  switch (gate.reason) {
    case 'history_days': {
      const falta = Math.max(0, need - have);
      return `Necesita ${dias(need)} de historia · llevas ${dias(have)}`
        + (falta > 0 ? ` · en ${dias(falta)}` : '');
    }
    case 'closed_months':
      return `Compara dos meses cerrados · tienes ${have} · antes no hay contra qué comparar`;
    case 'months_with_lot_cost':
      return `Necesita 2 meses con costo de lote cargado · tienes ${have}`;
    case 'cashiers':
      return `Necesita 2 cajeros o más · hoy ${have} · con menos, comparar a una persona es injusto`;
    case 'cancels':
      return `Necesita ${need} anulaciones en el equipo · van ${have}`;
    case 'cancelling_users':
      return 'Necesita anulaciones de dos personas distintas para poder comparar';
    case 'providers_quoting':
      return `Necesita el mismo producto cotizado por 2 proveedores · hay ${have}`;
    case 'price_list':
      return 'Necesita la lista de precios de tus proveedores';
    case 'expense_budget':
      return 'Sin presupuesto de gastos fijos cargado';
    case 'margin':
      return 'Sin margen calculable: falta el costo de lote de tus ventas';
    case 'sales_with_lot_cost':
      return `Necesita ${num(need)} ventas con costo de lote · van ${num(have)}`;
    case 'saving_too_small':
      return `El ahorro disponible hoy es de ${soles(gate.have)} al mes: muy poco para pedirte que cambies de proveedor`;
    case 'requires_capture':
      return 'No depende del tiempo: no se enciende hasta que exista el botón en el POS y alguien lo toque';
    case 'audit_table':
      return 'La auditoría de ventas no está disponible en esta instalación';
    default:
      return data?.unavailable ? 'No se pudo calcular' : 'Aún no hay dato suficiente';
  }
}

/** Etiqueta de la columna izquierda del panel «cuándo se enciende cada aviso». */
const WHEN_LABEL = {
  dead_stock: 'DÍA 90',
  stockouts: 'DÍA 14',
  supplier_savings: '2.ª COMPRA',
  overbuy: 'DÍA 30',
  margin_gap: 'MES 2',
  cancels: 'EQUIPO',
  demand_gap: 'NUEVO',
  breakeven: 'DÍA 30',
};

/** Título corto de cada aviso para el panel «cuándo se enciende cada aviso». */
export const NOTICE_TITLES = {
  dead_stock: 'Mercadería sin rotar',
  stockouts: 'Productos por agotarse',
  supplier_savings: 'Ahorro cambiando de proveedor',
  overbuy: 'No compres lo que ya tienes de sobra',
  margin_gap: 'Ventas suben pero utilidad no',
  cancels: 'Diferencias de anulaciones entre cajeros',
  demand_gap: 'Clientes que preguntaron por lo que no hay',
  breakeven: 'Cuánto vender al día para cubrir gastos',
};

/** Qué necesita cada aviso, dicho en una línea, para el panel de botica nueva. */
const WHEN_NEEDS = {
  dead_stock: '«sin venderse hace 90 días» exige, literalmente, 90 días de historia',
  stockouts: 'necesita 2 semanas de venta para que el promedio diario signifique algo',
  supplier_savings: 'necesita el mismo producto cotizado por dos proveedores distintos',
  overbuy: 'un mes completo de venta para saber cuánto te dura lo que ya tienes',
  margin_gap: 'compara dos meses cerrados: antes no hay contra qué comparar',
  cancels: 'necesita *2 cajeros o más* y al menos 30 anulaciones en el equipo — con menos, comparar a una persona es injusto',
  demand_gap: 'no depende del tiempo: *no se enciende nunca* hasta que exista el botón en el POS y alguien lo toque',
  breakeven: 'un mes completo, con el costo del lote cargado y el presupuesto de gastos',
};

// ── Los 8 avisos ───────────────────────────────────────────────────────────

/**
 * Construye los 8 avisos en el orden del diseño. Siempre devuelve los 8: los
 * apagados llevan `on:false` y su motivo, para que el panel de botica nueva
 * pueda enseñar qué falta sin volver a pedir nada al servidor.
 */
export function buildNotices(data) {
  const d = data || {};
  return NOTICE_ORDER.map((id, i) => {
    const raw = d[id] || { on: false, gate: null };
    // El aviso 7 no se enciende NUNCA, diga lo que diga el servidor: la
    // demanda no atendida no deja rastro y no hay frase honesta que mostrar.
    const on = id === 'demand_gap' ? false : !!raw.on;
    const base = {
      id,
      n: i + 1,
      on,
      when: WHEN_LABEL[id],
      needs: WHEN_NEEDS[id],
      gate: raw.gate || null,
      // Apagado por falta de dato (blocked) ≠ apagado porque hoy no hay nada
      // que reportar. Solo el primero se explica en «cuándo se enciende».
      blocked: !on && !!raw.gate,
      gateText: on ? null : gateText(raw.gate, d),
      requiresCapture: !!raw.requires_capture,
      amount: null,
      amountKind: null,
      title: null,
      detail: null,
      note: null,
      cta: null,
      proposal: raw.proposal || null,
    };
    const build = BUILDERS[id];
    return on && build ? { ...base, ...build(raw, d) } : base;
  });
}

const BUILDERS = {
  // 1 · Mercadería sin rotar ────────────────────────────────────────────────
  dead_stock(r) {
    const top = (r.items || [])[0] || null;
    const partes = [];
    partes.push(`${num(r.count)} ${plural(r.count, 'producto parado', 'productos parados')}`
      + (r.lots > r.count ? ` en ${num(r.lots)} lotes` : '') + '.');
    if (top) {
      partes.push(`El más caro: *${top.name}*, ${soles(top.value)} en ${num(top.qty)}`
        + ` ${plural(top.qty, 'unidad', 'unidades')}`
        + (top.last_sold ? ` desde ${mesCorto(top.last_sold)}` : ' y nunca se vendió') + '.');
    }
    if (r.expiring_soon > 0) {
      partes.push(`*${r.expiring_soon === 1 ? 'Uno de ellos vence' : `${num(r.expiring_soon)} de ellos vencen`}`
        + ' en los próximos 90 días.*');
    }
    return {
      icon: '🔴', tone: 'danger',
      source: 'lotes con stock + última venta',
      amount: r.value, amountKind: 'parado',
      title: `Tienes *${soles(r.value)}* en mercadería que no se vende hace ${dias(r.days)}.`,
      detail: partes.join(' '),
      cta: { label: 'Ver y liquidar', view: 'inventory' },
    };
  },

  // 2 · Productos por agotarse ──────────────────────────────────────────────
  stockouts(r) {
    const top = (r.items || [])[0] || null;
    const partes = ['Al ritmo de las últimas 4 semanas.'];
    if (top) {
      const ord = ordinal(top.rank);
      partes.push(`*${top.name}* te dura *${dias(top.days_left)}*`
        + (ord && top.rank <= 10 ? ` y es tu ${ord} más vendido` : '')
        + (top.lost_sales > 0 ? `: quedarte sin él te cuesta ~${soles(top.lost_sales)} de venta.` : '.'));
    }
    return {
      icon: '🟠', tone: 'warn',
      source: 'stock actual ÷ venta diaria',
      amount: null, amountKind: null,
      title: `*${num(r.count)} ${plural(r.count, 'producto se te acaba', 'productos se te acaban')}* esta semana.`,
      detail: partes.join(' '),
      cta: { label: 'Armar pedido', view: 'purchases' },
    };
  },

  // 3 · Ahorro cambiando de proveedor ───────────────────────────────────────
  supplier_savings(r) {
    const top = (r.items || [])[0] || null;
    const partes = ['Mismo producto, precio distinto — ya con la bonificación incluida en el costo real.'];
    if (top) {
      partes.push(`El mayor: *${top.name}* a *${top.best_provider || 'otro proveedor'}*`
        + ` (${soles(top.current_cost)} → ${soles(top.best_cost)} por unidad).`);
    }
    return {
      icon: '💰', tone: 'good',
      source: 'tus compras + lista de precios',
      amount: r.monthly, amountKind: 'ahorro',
      title: `Ahorras *${soles(r.monthly)} al mes* comprando ${num(r.count)}`
        + ` ${plural(r.count, 'producto', 'productos')} a otro proveedor.`,
      detail: partes.join(' '),
      cta: { label: 'Ver comparación', view: 'proveedores_micro' },
    };
  },

  // 4 · No compres X: tienes para N días ────────────────────────────────────
  overbuy(r) {
    const items = r.items || [];
    const top = items[0] || null;
    const otros = items.slice(1, 3)
      .map((x) => `${x.name} (${dias(x.days_left)})`)
      .join(' y ');
    const partes = [];
    if (top) {
      partes.push(`Si repites el pedido de siempre dejas *${soles(top.capital)}* parados en el estante.`);
    }
    if (otros) partes.push(`Lo mismo con ${otros}.`);
    if (r.count > 3) {
      partes.push(`En total son ${num(r.count)} productos con más de ${dias(r.days)} de stock`
        + ` y ${soles(r.capital)} de compra que puedes posponer.`);
    }
    return {
      icon: '📦', tone: 'good',
      source: 'stock ÷ venta diaria + tu último pedido',
      amount: r.capital, amountKind: 'evitable',
      title: top
        ? `No compres *${top.name}* esta semana: *tienes para ${dias(top.days_left)}*.`
        : `Tienes ${num(r.count)} productos con stock de sobra.`,
      detail: partes.join(' '),
      cta: { label: 'Ver antes de comprar', view: 'purchases' },
    };
  },

  // 5 · Ventas suben, utilidad no ───────────────────────────────────────────
  margin_gap(r) {
    const sp = Number(r.sales_pct);
    const pp = Number(r.profit_pct);
    const sube = sp >= 0;
    const causas = [];
    if (r.cost_up_count > 0) {
      causas.push(`${num(r.cost_up_count)} ${plural(r.cost_up_count, 'producto te subió', 'productos te subieron')} de costo`);
    }
    const dPrev = r.prev?.discount_pct;
    const dCurr = r.curr?.discount_pct;
    if (dPrev != null && dCurr != null && dCurr > dPrev) {
      causas.push(`los descuentos del mostrador pasaron de ${pct(dPrev)} a ${pct(dCurr)}`);
    }
    const detalle = [
      `${soles(Math.abs(r.sales_delta))} ${sube ? 'más' : 'menos'} de venta`
        + ` ${sube ? 'dejaron' : 'restaron'} ${Math.abs(r.profit_delta) < Math.abs(r.sales_delta) ? 'apenas' : ''}`
        + ` *${soles(Math.abs(r.profit_delta))}* de utilidad.`,
      causas.length ? `${causas.length === 1 ? 'Una causa visible' : 'Dos causas visibles'}: ${causas.join(', y ')}.` : '',
    ].filter(Boolean).join(' ');
    return {
      icon: '📈', tone: 'warn',
      source: 'ventas + costo de lote',
      amount: null, amountKind: null,
      title: `Vendiste *${pct(Math.abs(sp))} ${sube ? 'más' : 'menos'}* que el mes pasado,`
        + ` pero ganaste ${pp < sp ? 'solo ' : ''}*${pct(Math.abs(pp))} ${pp >= 0 ? 'más' : 'menos'}*.`,
      detail: detalle.replace(/\s+/g, ' ').trim(),
      note: 'calculado con el costo del LOTE, no con el de la ficha',
      cta: { label: 'Ver qué cambió', view: 'sales' },
    };
  },

  // 6 · Anulaciones por cajero — es una persona real ────────────────────────
  cancels(r) {
    const t = r.top || {};
    const partes = [
      'Es un dato, no una conclusión: puede ser el turno con más cambios de producto,'
      + ' un lector de código que falla o un error de digitación que se repite.',
      '*Lo que corresponde es preguntar*',
    ];
    if (t.quick > 0) {
      partes[1] += ` — ${num(t.quick)} de las ${num(t.count)} fueron en los primeros 2 minutos de la venta,`
        + ' que es lo que pasa cuando algo se digita mal.';
    } else {
      partes[1] += '.';
    }
    return {
      icon: '👤', tone: 'neutral',
      source: 'auditoría de ventas por usuario',
      amount: null, amountKind: null,
      title: `*${t.name}* anuló *${num(t.count)} ${plural(t.count, 'venta', 'ventas')}* este mes.`
        + ` El resto del equipo anuló *${num(r.others_avg)}* en promedio.`,
      detail: partes.join(' '),
      cta: { label: `Ver las ${num(t.count)} anulaciones`, view: 'alertas' },
    };
  },

  // 7 · No tiene builder: nunca se enciende (ver demandGapCopy).

  // 8 · Cuánto vender al día para cubrir gastos ─────────────────────────────
  breakeven(r) {
    const ok = Number(r.today_sales) >= Number(r.daily_target);
    const partes = ['Gastos fijos del mes ÷ días que abres ÷ tu margen.'];
    if (r.days_above + r.days_below > 0) {
      partes.push(`Este mes cerraste ${num(r.days_above)} ${plural(r.days_above, 'día', 'días')} por encima`
        + ` de la línea y ${num(r.days_below)} por debajo.`);
    }
    return {
      icon: '💵', tone: 'good',
      source: 'presupuesto de gastos + margen real',
      amount: null, amountKind: null,
      title: `Para cubrir tus gastos necesitas vender *${soles(r.daily_target)} al día*.`
        + ` Hoy llevas *${soles(r.today_sales)}* ${ok ? '✅' : ''}`.trimEnd(),
      detail: partes.join(' '),
      cta: { label: 'Ver el cálculo', view: 'expenses' },
    };
  },
};

/**
 * Copia fija del aviso 7. No es un builder porque el aviso NUNCA se enciende:
 * hoy nadie registra que un cliente pidió algo que no había, y buscar en el POS
 * no sirve como prueba (el cajero busca por muchas razones).
 */
export const DEMAND_GAP_COPY = {
  headline: '«9 clientes preguntaron por productos que no tienes»',
  badge: 'REQUIERE CAPTURA NUEVA',
  why: 'Hoy *este aviso no se puede calcular*: cuando un cliente pide algo que no hay, nadie lo'
    + ' registra en ninguna parte — la venta simplemente no ocurre y no deja rastro. Buscar en el'
    + ' POS tampoco sirve como prueba: el cajero busca por muchas razones.',
  proposal: 'Para que exista hace falta *un botón en el buscador del POS*: cuando no aparece lo que'
    + ' el cliente pide, el cajero toca «me lo pidieron y no había» y eso queda anotado con producto,'
    + ' fecha y hora. Un toque, sin formulario, o nadie lo usa.',
  buttonLabel: 'Me lo pidieron y no había',
  buttonNote: 'Un toque. Sin formulario, sin nombre del cliente, sin obligar a nada.',
};

/**
 * «EN JUEGO AHORA MISMO»: plata parada + ahorro disponible + compra evitable.
 * Solo suma avisos encendidos — no hay total de algo que no se está mostrando.
 */
export function inPlayTotal(notices) {
  return (notices || [])
    .filter((n) => n.on && n.amount != null && n.amountKind)
    .reduce((acc, n) => acc + (Number(n.amount) || 0), 0);
}

/** Cuántos avisos tienen dato suficiente hoy (para el subtítulo «7 de 8»). */
export function noticesOnCount(notices) {
  return (notices || []).filter((n) => n.on).length;
}

// ── 129 Utilidad por hora + 131 Hora valle ─────────────────────────────────

/**
 * Convierte las franjas en las cuatro DECISIONES de la columna derecha. El
 * gráfico es el argumento; esto es el producto. Nadie cambia un turno mirando
 * barras.
 */
export function buildHourly(data) {
  const h = data?.hourly || {};
  if (!h.on) {
    return { on: false, gate: h.gate || null, gateText: gateText(h.gate, data), decisions: [] };
  }

  const buckets = h.buckets || [];
  const peak = h.peak || null;
  const valley = h.valley || null;
  const morning = h.morning || null;
  const best = h.best_block || null;
  const worst = h.worst_block || null;
  const decisions = [];

  if (peak) {
    decisions.push({
      id: 'peak',
      tone: 'good',
      title: `Tu día se decide ${franja(peak.h0, peak.h1)}`,
      badge: `${pct(peak.profit_pct)} de la utilidad`,
      body: `En esas 2 horas ganas *${soles(peak.profit_day)}* al día`
        + (morning && morning.h0 !== peak.h0
          ? `: más que ${franja(morning.h0, morning.h1)}, que te deja ${soles(morning.profit_day)}.`
          : '.')
        + ' Es la franja donde *no debería haber una sola persona* en mostrador,'
        + ' ni cerrarse la caja para cuadrar.',
      link: { label: 'Ver ventas del día', view: 'sales' },
    });
  }

  if (valley && (!peak || valley.h0 !== peak.h0)) {
    decisions.push({
      id: 'valley',
      tone: 'warn',
      title: `${cap(franja(valley.h0, valley.h1))} casi no entra nadie`,
      badge: `${pct(valley.revenue_pct)} de tus ventas`,
      body: `Dos horas que dejan *${soles(valley.profit_day)}* al día. Ahí van el almuerzo, la limpieza,`
        + ' el conteo de inventario y la recepción de mercadería — no'
        + (peak ? ` ${franja(peak.h0, peak.h1)}` : ' en la hora pico') + ', que es cuando cada minuto de mostrador vale.',
      link: { label: 'Ver inventario', view: 'inventory' },
    });
  }

  if (morning && (!peak || morning.h0 !== peak.h0) && (!valley || morning.h0 !== valley.h0)) {
    decisions.push({
      id: 'morning',
      tone: 'plain',
      title: `Abrir a las ${hora12(morning.h0)} te deja ${soles(morning.profit_day)}`,
      body: 'Las dos primeras horas son de las más flojas del día. No dice «cierra»: dice que'
        + ' *esas horas no aguantan dos personas*, y que si alguien entra tarde, que sea en la'
        + ' mañana y no en la hora pico.',
    });
  }

  if (best) {
    decisions.push({
      id: 'week',
      tone: 'plain',
      title: `El ${DOW_LONG[best.dow]} ${franja(best.h0, best.h1)} es tu mejor bloque de la semana`,
      body: 'Si hay un día para tener a todos, es ese.'
        + (worst && (worst.dow !== best.dow || worst.h0 !== best.h0)
          ? ` Y el más flojo es el ${DOW_LONG[worst.dow]} ${franja(worst.h0, worst.h1)}.`
          : ''),
    });
  }

  const maxProfit = Math.max(0, ...buckets.map((b) => Number(b.profit_day) || 0));
  const maxRevenue = Math.max(0, ...buckets.map((b) => Number(b.revenue_day) || 0));

  return {
    on: true,
    gate: null,
    gateText: null,
    weeks: h.weeks,
    windowDays: h.window_days,
    tickets: h.tickets,
    profitDay: h.profit_day,
    revenueDay: h.revenue_day,
    buckets,
    peak, valley, morning,
    best, worst,
    heatmap: h.heatmap || [],
    heatmapConfident: !!h.heatmap_confident,
    maxProfit, maxRevenue,
    decisions,
  };
}

/** Altura de barra en % — nunca 0 para una franja con venta (se vería «cerrada»). */
export function barPct(value, max) {
  const v = Number(value) || 0;
  const m = Number(max) || 0;
  if (m <= 0) return 0;
  if (v <= 0) return 0;
  return Math.max(4, Math.round((v / m) * 100));
}

// ── Botica nueva: qué falta para que esta pantalla sirva ───────────────────

/**
 * El estado que casi siempre se olvida. Una botica de 3 días abre esta misma
 * pantalla: en vez de gráficos vacíos, ve exactamente qué le falta y qué de
 * eso depende de ella.
 */
export function buildReadiness(data) {
  const r = data?.readiness || null;
  const notices = buildNotices(data);
  const on = noticesOnCount(notices);
  if (!r) {
    return { available: false, show: true, onCount: on, total: notices.length, bars: [], actions: [] };
  }

  const bars = [
    {
      id: 'days',
      label: 'Días vendiendo',
      have: r.history_days, need: r.target_days,
      tone: r.history_days >= r.target_days ? 'ok' : 'plain',
    },
    {
      id: 'sales',
      label: 'Ventas registradas',
      have: r.sales_count, need: r.target_sales,
      tone: r.sales_count >= r.target_sales ? 'ok' : 'plain',
    },
    {
      // El único que depende del dueño HOY: sin costo de lote no hay utilidad,
      // ni margen, ni punto de equilibrio.
      id: 'lot_cost',
      label: 'Productos con costo de lote cargado',
      have: r.products_with_lot_cost, need: r.products_total,
      tone: r.products_total > 0 && r.products_with_lot_cost >= r.products_total ? 'ok' : 'warn',
      note: 'Sin el costo del lote no hay utilidad, ni margen, ni punto de equilibrio.'
        + ' Es lo único que depende de ti hoy.',
      action: { label: 'Cargar costos', view: 'inventory' },
    },
  ];

  const actions = [];
  const be = data?.breakeven || {};
  if (!be.on && be.gate?.reason === 'expense_budget') {
    actions.push({
      id: 'budget',
      label: '*Gastos fijos del mes* — sin presupuesto cargado',
      action: { label: 'Cargarlos', view: 'expenses' },
    });
  }

  // La pantalla completa se muestra mientras algo relevante siga apagado.
  const show = bars.some((b) => b.tone !== 'ok') || actions.length > 0 || on < notices.length;

  return {
    available: true,
    show,
    onCount: on,
    total: notices.length,
    days: r.history_days,
    sellingDays: r.selling_days,
    sales: r.sales_count,
    bars,
    actions,
    headline: `Llevas *${dias(r.history_days)}* y *${num(r.sales_count)} ${plural(r.sales_count, 'venta', 'ventas')}*.`,
  };
}

/** Progreso 0–100 de una barra de preparación, acotado. */
export function readinessPct(have, need) {
  const h = Number(have) || 0;
  const n = Number(need) || 0;
  if (n <= 0) return 0;
  return Math.max(0, Math.min(100, Math.round((h / n) * 100)));
}

/** Declaración honesta de cobertura del costo de lote, o null si no aplica. */
export function coverageNote(data) {
  const c = data?.cost_coverage;
  if (!c || !c.items) return null;
  if (!c.sales_excluded) {
    return `Utilidad calculada con el costo del lote en las ${num(c.sales)} ventas de las últimas 4 semanas.`;
  }
  return `Utilidad calculada con el costo del lote. Quedaron fuera *${num(c.sales_excluded)}`
    + ` ${plural(c.sales_excluded, 'venta', 'ventas')}* sin lote enlazado, de ${num(c.sales)}.`;
}

// ── Auxiliares privados ────────────────────────────────────────────────────

function cap(s) {
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : s;
}

const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio',
  'julio', 'agosto', 'setiembre', 'octubre', 'noviembre', 'diciembre'];

/** '2026-05-14' → 'mayo'. Sin Date(): un string ISO no necesita zona horaria. */
export function mesCorto(iso) {
  const m = String(iso || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return '';
  const idx = Number(m[2]) - 1;
  return MESES[idx] || '';
}

/** Parte un texto con `*marcas*` en segmentos {text, bold} — la vista los pinta. */
export function segments(text) {
  const out = [];
  const raw = String(text || '');
  let i = 0;
  const re = /\*([^*]+)\*/g;
  let m;
  while ((m = re.exec(raw)) !== null) {
    if (m.index > i) out.push({ text: raw.slice(i, m.index), bold: false });
    out.push({ text: m[1], bold: true });
    i = m.index + m[0].length;
  }
  if (i < raw.length) out.push({ text: raw.slice(i), bold: false });
  return out;
}
