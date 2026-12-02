// ═══════════════════════════════════════════════════════════════════════════
// Pedidos por cliente — ayudas puras, sin React.
//
// El backend (/botica/pedidos-por-cliente) ya une las órdenes del mismo cliente.
// Aquí se reparte el stock: se recorre la lista en el orden de prioridad y cada
// cliente recibe de cada perfume lo que pidió mientras alcance. Se calcula en el
// navegador porque el dueño corrige a mano cuánto le llegó y el resultado tiene
// que cambiar al instante.
// ═══════════════════════════════════════════════════════════════════════════

export const ENTREGA = { COMPLETO: 'COMPLETO', PARCIAL: 'PARCIAL', NADA: 'NADA' };

export const PRIORIDADES = [
  { id: 'monto', label: 'Pedido más grande primero' },
  { id: 'llegada', label: 'Quien pidió primero' },
];

// Lo que se hace con un perfume que le falta a un cliente (Henrry, 06-11-2026).
export const DECISIONES = [
  { id: 'cambiar', label: 'Cambiar por otro' },
  { id: 'esperar', label: 'Esperar a que llegue' },
  { id: 'devolver', label: 'Devolver dinero' },
];
export const SIN_DECIDIR = 'SIN DECIDIR';

const texto = (v) => (v == null ? '' : String(v));

/** Cómo se lee una decisión en la grilla, en Órdenes y en el Excel. */
export function textoDecision(d) {
  if (!d?.decision) return '';
  if (d.decision === 'cambiar') return `Cambiar por ${d.reemplazo || 'otro'}`;
  if (d.decision === 'devolver') return d.monto != null ? `Devolver S/ ${Number(d.monto).toFixed(2)}` : 'Devolver dinero';
  return 'Esperar a que llegue';
}

/** Orden en que se reparte (y en que se numera la lista). No muta la entrada. */
export function ordenarClientes(clientes = [], prioridad = 'monto') {
  const lista = [...clientes];
  if (prioridad === 'llegada') {
    lista.sort((a, b) => texto(a.primera).localeCompare(texto(b.primera)) || b.total - a.total);
  } else {
    lista.sort((a, b) => b.total - a.total || b.unidades - a.unidades || texto(a.primera).localeCompare(texto(b.primera)));
  }
  return lista;
}

/** Stock con el que se reparte: lo que el dueño escribió y, si no tocó nada, el del sistema. */
export function stockEfectivo(productos = [], editado = {}) {
  const out = {};
  for (const p of productos) {
    const e = editado[p.clave];
    const n = e === undefined || e === null || e === '' ? Number(p.stock ?? 0) : Number(e);
    out[p.clave] = Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
  }
  return out;
}

/**
 * Reparte el stock entre los clientes.
 * @returns {{clientes: Array, productos: Array, totales: Object}}
 *   clientes  → cada uno con n (puesto), tengo, falta, entrega y sus líneas con tengo/falta
 *   productos → por perfume: stock, pedido, tengo (lo que se entrega), sobra, falta
 */
export function repartir(clientes = [], productos = [], stock = {}, prioridad = 'monto', faltantes = []) {
  const queda = { ...stock };
  const entregado = {};
  const decididas = new Map(faltantes.map((f) => [`${f.cliente_clave}|${f.producto_clave}`, f]));
  const cambios = {};       // unidades prometidas como reemplazo, por perfume
  const cuentas = { sinDecidir: 0, cambiar: 0, esperar: 0, devolver: 0 };
  const lista = ordenarClientes(clientes, prioridad).map((c, i) => {
    let tengo = 0;
    const lineas = (c.lineas || []).map((l) => {
      const hay = Math.max(0, Number(queda[l.clave] ?? 0));
      const t = Math.min(Number(l.cantidad || 0), hay);
      queda[l.clave] = hay - t;
      entregado[l.clave] = (entregado[l.clave] || 0) + t;
      tengo += t;
      const falta = Number(l.cantidad || 0) - t;
      // La decisión solo cuenta mientras el perfume siga faltando.
      const decision = falta > 0 ? decididas.get(`${c.clave}|${l.clave}`) || null : null;
      if (falta > 0) cuentas[decision?.decision || 'sinDecidir'] += 1;
      if (decision?.decision === 'cambiar' && decision.reemplazo_product_id) {
        const k = `p:${decision.reemplazo_product_id}`;
        cambios[k] = (cambios[k] || 0) + falta;
      }
      return { ...l, tengo: t, falta, decision };
    });
    const falta = Number(c.unidades || 0) - tengo;
    const entrega = falta === 0 ? ENTREGA.COMPLETO : tengo === 0 ? ENTREGA.NADA : ENTREGA.PARCIAL;
    return { ...c, n: i + 1, lineas, tengo, falta, entrega };
  });

  const prods = productos.map((p) => {
    const s = Number(stock[p.clave] ?? 0);
    const t = entregado[p.clave] || 0;
    const c = cambios[p.clave] || 0;
    return { ...p, reparto: s, tengo: t, cambios: c, sobra: s - t - c, falta: Number(p.pedido || 0) - t };
  });

  const cuenta = (e) => lista.filter((c) => c.entrega === e).length;
  return {
    clientes: lista,
    productos: prods,
    cambios,                // perfume → unidades prometidas como reemplazo (también de los que nadie pidió)
    totales: {
      clientes: lista.length,
      unidades: lista.reduce((s, c) => s + Number(c.unidades || 0), 0),
      tengo: lista.reduce((s, c) => s + c.tengo, 0),
      falta: lista.reduce((s, c) => s + c.falta, 0),
      total: Math.round(lista.reduce((s, c) => s + Number(c.total || 0), 0) * 100) / 100,
      completos: cuenta(ENTREGA.COMPLETO), parciales: cuenta(ENTREGA.PARCIAL), nada: cuenta(ENTREGA.NADA),
      decisiones: cuentas,
    },
  };
}

/**
 * Decisiones que ya no aplican: el perfume dejó de faltarle a ese cliente.
 * Solo mira las que se tomaron con el mismo contexto (alcance, prioridad y campañas):
 * con otra selección el reparto es otro y no dice nada sobre aquella decisión.
 */
export function decisionesCaducas(reparto, faltantes = [], contexto = '') {
  const falta = new Map();
  for (const c of reparto.clientes) for (const l of c.lineas) falta.set(`${c.clave}|${l.clave}`, l.falta);
  return faltantes.filter((f) => f.contexto === contexto && falta.get(`${f.cliente_clave}|${f.producto_clave}`) === 0);
}

/** Perfumes que se pueden ofrecer como cambio: lo que sobra de los pedidos y lo que hay de los que nadie pidió. */
export function candidatosCambio(reparto, otros = [], excluir = '') {
  const delReparto = reparto.productos.filter((p) => p.product_id).map((p) => ({ clave: p.clave, product_id: p.product_id, nombre: p.nombre, sobra: p.sobra }));
  const delCatalogo = otros.map((p) => ({ clave: p.clave, product_id: p.product_id, nombre: p.nombre, sobra: Number(p.stock || 0) - (reparto.cambios[p.clave] || 0) }));
  return [...delReparto, ...delCatalogo].filter((p) => p.clave !== excluir && p.sobra > 0)
    .sort((a, b) => texto(a.nombre).localeCompare(texto(b.nombre), 'es'));
}

/** Celular como lo escribe la gente: sin el 51 y en grupos de tres. */
export function celular(numero) {
  const d = texto(numero).replace(/\D/g, '');
  const n = d.length === 11 && d.startsWith('51') ? d.slice(2) : d;
  return n.length === 9 ? `${n.slice(0, 3)} ${n.slice(3, 6)} ${n.slice(6)}` : texto(numero);
}

// ── Las tres hojas (lo mismo se pinta en la grilla y se descarga en Excel) ──
// tipo: 'texto' | 'entero' | 'dinero' | 'entrega'; `editable` solo en Stock.

export function hojaPedidos(reparto) {
  const filas = [];
  for (const c of reparto.clientes) {
    c.lineas.forEach((l, i) => filas.push({
      id: `${c.clave}|${l.clave}`, primera: i === 0,
      n: c.n, cliente: c.nombre || '', celular: celular(c.numero), dni: c.dni || '', ordenes: (c.codigos || []).join(', '),
      perfume: l.nombre, marca: l.marca || '', precio: l.precio, pedido: l.cantidad, tengo: l.tengo, falta: l.falta,
      que: l.falta > 0 ? textoDecision(l.decision) || SIN_DECIDIR : '',
      entrega: c.entrega, subtotal: l.subtotal, total: i === 0 ? c.total : null,
      _c: c, _l: l,
    }));
  }
  return {
    id: 'pedidos', nombre: 'Pedidos',
    columnas: [
      { k: 'n', titulo: 'N°', tipo: 'entero', ancho: 6 },
      { k: 'cliente', titulo: 'CLIENTE', tipo: 'texto', ancho: 24 },
      { k: 'celular', titulo: 'CELULAR', tipo: 'texto', ancho: 14 },
      { k: 'dni', titulo: 'DNI / RUC', tipo: 'texto', ancho: 13 },
      { k: 'ordenes', titulo: 'ÓRDENES', tipo: 'texto', ancho: 22 },
      { k: 'perfume', titulo: 'PERFUME', tipo: 'texto', ancho: 30 },
      { k: 'marca', titulo: 'MARCA', tipo: 'texto', ancho: 14 },
      { k: 'precio', titulo: 'PRECIO', tipo: 'dinero', ancho: 10 },
      { k: 'pedido', titulo: 'PEDIDO', tipo: 'entero', ancho: 9, suma: true },
      { k: 'tengo', titulo: 'TENGO', tipo: 'entero', ancho: 9, suma: true },
      { k: 'falta', titulo: 'FALTA', tipo: 'entero', ancho: 9, suma: true, alerta: true },
      { k: 'que', titulo: 'QUÉ HACER', tipo: 'decision', ancho: 30 },
      { k: 'entrega', titulo: 'ENTREGA', tipo: 'entrega', ancho: 12 },
      { k: 'subtotal', titulo: 'SUB-TOTAL', tipo: 'dinero', ancho: 12, suma: true },
      { k: 'total', titulo: 'TOTAL CLIENTE', tipo: 'dinero', ancho: 14 },
    ],
    filas,
  };
}

/** «Esperar ×2 · Cambiar ×1 · Sin decidir ×1» de los perfumes que le faltan a un cliente. */
export function resumenDecisiones(c) {
  const n = {};
  for (const l of c.lineas || []) {
    if (!(l.falta > 0)) continue;
    const k = l.decision?.decision ? DECISIONES.find((d) => d.id === l.decision.decision)?.label.split(' ')[0] : 'Sin decidir';
    n[k] = (n[k] || 0) + 1;
  }
  return Object.entries(n).map(([k, v]) => `${k} ×${v}`).join(' · ');
}

export function hojaClientes(reparto) {
  return {
    id: 'clientes', nombre: 'Clientes',
    columnas: [
      { k: 'n', titulo: 'N°', tipo: 'entero', ancho: 6 },
      { k: 'cliente', titulo: 'CLIENTE', tipo: 'texto', ancho: 26 },
      { k: 'celular', titulo: 'CELULAR', tipo: 'texto', ancho: 14 },
      { k: 'dni', titulo: 'DNI / RUC', tipo: 'texto', ancho: 13 },
      { k: 'nordenes', titulo: 'N° ÓRDENES', tipo: 'entero', ancho: 11, suma: true },
      { k: 'ordenes', titulo: 'ÓRDENES', tipo: 'texto', ancho: 26 },
      { k: 'pedido', titulo: 'PEDIDO', tipo: 'entero', ancho: 9, suma: true },
      { k: 'tengo', titulo: 'TENGO', tipo: 'entero', ancho: 9, suma: true },
      { k: 'falta', titulo: 'FALTA', tipo: 'entero', ancho: 9, suma: true, alerta: true },
      { k: 'que', titulo: 'QUÉ HACER', tipo: 'texto', ancho: 34 },
      { k: 'entrega', titulo: 'ENTREGA', tipo: 'entrega', ancho: 12 },
      { k: 'total', titulo: 'TOTAL', tipo: 'dinero', ancho: 12, suma: true },
    ],
    filas: reparto.clientes.map((c) => ({
      id: c.clave, primera: true, n: c.n, cliente: c.nombre || '', celular: celular(c.numero), dni: c.dni || '',
      nordenes: c.ordenes, ordenes: (c.codigos || []).join(', '), pedido: c.unidades, tengo: c.tengo, falta: c.falta,
      que: resumenDecisiones(c), entrega: c.entrega, total: c.total,
    })),
  };
}

export function hojaStock(reparto) {
  return {
    id: 'stock', nombre: 'Stock',
    columnas: [
      { k: 'perfume', titulo: 'PERFUME', tipo: 'texto', ancho: 32 },
      { k: 'marca', titulo: 'MARCA', tipo: 'texto', ancho: 14 },
      { k: 'sistema', titulo: 'STOCK SISTEMA', tipo: 'entero', ancho: 14 },
      { k: 'reparto', titulo: 'TENGO PARA REPARTIR', tipo: 'entero', ancho: 20, suma: true, editable: true },
      { k: 'pedido', titulo: 'PEDIDO', tipo: 'entero', ancho: 9, suma: true },
      { k: 'tengo', titulo: 'SE ENTREGA', tipo: 'entero', ancho: 12, suma: true },
      { k: 'cambios', titulo: 'PARA CAMBIOS', tipo: 'entero', ancho: 14, suma: true },
      { k: 'sobra', titulo: 'SOBRA', tipo: 'entero', ancho: 9, suma: true },
      { k: 'falta', titulo: 'FALTA', tipo: 'entero', ancho: 9, suma: true, alerta: true },
    ],
    filas: reparto.productos.map((p) => ({
      id: p.clave, primera: true, perfume: p.nombre, marca: p.marca || '', sistema: p.stock,
      reparto: p.reparto, pedido: p.pedido, tengo: p.tengo, cambios: p.cambios, sobra: p.sobra, falta: p.falta,
    })),
  };
}

// ── Filtros y orden de la grilla ──

/**
 * Filtro de una columna, como el «filtro de número» de Excel.
 * Texto: contiene (sin tildes ni mayúsculas). Número: `>0`, `>=3`, `<5`, `=2`, `<>0` o el número solo.
 */
export function coincide(valor, filtro, tipo) {
  const f = texto(filtro).trim();
  if (!f) return true;
  if (tipo === 'entero' || tipo === 'dinero') {
    const m = f.replace(',', '.').match(/^(>=|<=|<>|!=|>|<|=)?\s*(-?\d+(?:\.\d+)?)$/);
    if (!m) return true; // a medio escribir: no esconder todo
    const n = Number(m[2]);
    const v = valor == null || valor === '' ? null : Number(valor);
    if (v === null) return false;
    switch (m[1] || '=') {
      case '>': return v > n;
      case '>=': return v >= n;
      case '<': return v < n;
      case '<=': return v <= n;
      case '<>': case '!=': return v !== n;
      default: return v === n;
    }
  }
  const plano = (s) => texto(s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  return plano(valor).includes(plano(f));
}

export function filtrarYOrdenar(hoja, filtros = {}, orden = null) {
  let filas = hoja.filas.filter((f) => hoja.columnas.every((c) => coincide(f[c.k], filtros[c.k], c.tipo === 'entrega' ? 'texto' : c.tipo)));
  if (orden?.k) {
    const col = hoja.columnas.find((c) => c.k === orden.k);
    const num = col && (col.tipo === 'entero' || col.tipo === 'dinero');
    const dir = orden.dir === 'desc' ? -1 : 1;
    filas = [...filas].sort((a, b) => {
      const x = a[orden.k]; const y = b[orden.k];
      if (num) return ((x ?? -Infinity) - (y ?? -Infinity)) * dir;
      return texto(x).localeCompare(texto(y), 'es', { numeric: true }) * dir;
    });
  }
  return filas;
}

export function sumar(filas, columna) {
  const s = filas.reduce((t, f) => t + Number(f[columna.k] || 0), 0);
  return columna.tipo === 'dinero' ? Math.round(s * 100) / 100 : s;
}

/** Letra de columna de Excel: 0 → A, 25 → Z, 26 → AA. */
export function letra(i) {
  let s = ''; let n = i;
  do { s = String.fromCharCode(65 + (n % 26)) + s; n = Math.floor(n / 26) - 1; } while (n >= 0);
  return s;
}
