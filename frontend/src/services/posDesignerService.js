import '../styles/vistas/pos-designer.css';
import '../styles/vistas/comun-pos-designer--pos.css';
// ══════════════════════════════════════════════════════════════════════════
// posDesignerService — el modelo del «POS Designer».
//
// El encargo venía de un cliente que dijo que el punto de venta se ve
// apachurrado. La respuesta no es un rediseño fijo —lo que a uno le sobra a
// otro le falta— sino dejar que cada negocio decida qué ve y con cuánto aire.
//
// # CÓMO SE APLICA, Y POR QUÉ ASÍ
//
// Se añade una clase modificadora y unas variables CSS en la RAÍZ del POS. Las
// reglas viven al final de styles.css. Es el mismo patrón que ya usa la app
// «Frigorífico v2» (`.pos-v2-topline`) y el que usa el propio POS cuando la
// caja está cerrada (`.pos-cash-closed`, que esconde cinco bloques).
//
// Lo que NO se hace es desmontar JSX condicionalmente. El POS monta sus modales
// al final del árbol y varios flujos de cobro hacen setModal(...) dando por
// hecho que están ahí: desmontar un bloque por configuración convertiría un
// «no me gusta ver esto» en un cobro que no se puede completar. Ocultar por CSS
// no puede romper un flujo; desmontar sí.
//
// # LO QUE NO SE PUEDE OCULTAR
//
// Hay bloques que no son decoración: son el único camino para hacer algo.
// Ocultarlos no deja un POS más limpio, deja un POS que no vende. Están
// marcados `esencial` y ni siquiera se ofrecen.
// ══════════════════════════════════════════════════════════════════════════

export const SLUG_POS_DESIGNER = 'pos-designer';

/* ── Bloques del POS ──────────────────────────────────────────────────────── */
//
// `sel` es el selector DENTRO del POS. `esencial` significa que ocultarlo
// rompe la venta, y el porqué está escrito para que nadie lo «desbloquee» un
// día por parecerle exagerado.

export const BLOQUES = [
  // ── Se pueden ocultar ───────────────────────────────────────────────────
  {
    id: 'bestsellers',
    label: 'Tablero de más vendidos',
    sel: '.pos-bestsellers-grid',
    desc: 'La rejilla de productos frecuentes que aparece con la búsqueda vacía.',
  },
  {
    id: 'totales',
    label: 'Desglose de totales',
    sel: '.pos-v63-totals',
    desc: 'Subtotal e IGV. El importe final sigue visible en el botón de cobrar.',
  },
  {
    id: 'descuentos',
    label: 'Descuentos y promociones',
    sel: '.pos-discount-summary',
    desc: 'El resumen de promociones aplicadas.',
    aviso: 'El panel de promociones sigue accesible; solo se oculta el resumen.',
  },
  {
    id: 'vuelto',
    label: 'Efectivo recibido y vuelto',
    sel: '.pos-v63-pay-panel .form-grid.one',
    desc: 'La casilla para escribir con cuánto paga el cliente.',
    aviso: 'El cajero pierde el cálculo automático del vuelto.',
  },
  {
    id: 'fidelizacion',
    label: 'Aviso de cliente frecuente',
    sel: '.pos-v63-aside .state-card.success',
    desc: 'La tarjeta verde de cliente fidelizado.',
  },
  {
    id: 'chips',
    label: 'Botonera de atajos',
    sel: '.pos-sale-actions .pos-sale-chip',
    desc: 'Los botones Lista, Más vendidos, Lotes e historial.',
    aviso: 'El selector de caja NO se oculta: sin él no se puede vincular la venta a una caja.',
  },
  {
    id: 'serie',
    label: 'Selector de serie',
    sel: '.pos-series-box',
    desc: 'Elegir la serie del comprobante.',
    aviso: 'Con varios puntos de emisión, la venta saldría siempre con la serie por defecto.',
  },

  // ── Intocables ──────────────────────────────────────────────────────────
  {
    id: 'cobrar', label: 'Botón de cobrar', sel: '.pos-v63-charge-btn', esencial: true,
    desc: 'Es el único disparador del cobro en toda la pantalla. No hay atajo de teclado ni otra ruta.',
  },
  {
    id: 'carrito', label: 'Tabla del carrito', sel: '.cart-table', esencial: true,
    desc: 'Contiene los únicos campos de cantidad y precio. Sin ella no se corrige un escaneo mal leído, y el cobro rechaza líneas con cantidad cero.',
  },
  {
    id: 'busqueda', label: 'Barra de búsqueda', sel: '.pos-sale-searchbar', esencial: true,
    desc: 'Es por donde escribe el lector de código de barras. Ocultarla deja el escáner inservible.',
  },
  {
    id: 'resultados', label: 'Lista de resultados', sel: '.pos-v63-suggestions', esencial: true,
    desc: 'Una de las tres formas de añadir producto, y la única cuando se busca por nombre.',
  },
  {
    id: 'medios', label: 'Métodos de pago', sel: '.pos-v63-pay-grid', esencial: true,
    desc: 'El cobro se bloquea sin medio de pago elegido, y arranca sin ninguno. Ocultarla congela el POS.',
  },
  {
    id: 'caja', label: 'Selector de caja', sel: '.pos-cash-selector', esencial: true,
    desc: 'El cobro aborta si no hay caja abierta y abre este selector.',
  },
];

export const OCULTABLES = BLOQUES.filter((b) => !b.esencial);
export const ESENCIALES = BLOQUES.filter((b) => b.esencial);

const IDS_OCULTABLES = OCULTABLES.map((b) => b.id);

/* ── Aire y proporción ────────────────────────────────────────────────────── */

export const DENSIDADES = [
  { id: 'compacta', label: 'Compacta', desc: 'Cabe más en pantalla. La de siempre.', gap: '10px' },
  { id: 'comoda',   label: 'Cómoda',   desc: 'Más aire entre bloques.',              gap: '18px' },
  { id: 'amplia',   label: 'Amplia',   desc: 'Para pantallas grandes o vista cansada.', gap: '26px' },
];

export const ANCHOS_PANEL = [
  { id: 'estrecho', label: 'Estrecho', valor: '300px' },
  { id: 'normal',   label: 'Normal',   valor: '360px' },
  { id: 'ancho',    label: 'Ancho',    valor: '440px' },
];

/* ── El selector de caja ─────────────────────────────────────────────────── */
//
// Hoy es una tarjeta de hasta 360 px de ancho y 52 de alto, con título y
// subtítulo. En una fila que comparte con el buscador y seis atajos, no cabe:
// se va a su propia línea y deja el buscador estrecho, que es justo el campo
// donde se escanea. En «compacta» se reduce a una píldora de la altura de los
// demás atajos y el buscador se queda con el sitio.
//
// El valor por defecto sigue siendo la tarjeta: cambiarle el POS a quien no lo
// pidió es exactamente lo que esta app existe para evitar.
export const CAJAS = [
  { id: 'tarjeta',  label: 'Tarjeta',  desc: 'Con turno y cajero a la vista. La de siempre.' },
  { id: 'compacta', label: 'Compacta', desc: 'Una píldora como los demás atajos. Deja el buscador mucho más ancho.' },
];

export const CONFIG_POR_DEFECTO = {
  densidad: 'compacta',
  ancho: 'normal',
  caja: 'tarjeta',
  ocultos: [],
};

/* ── Normalización ────────────────────────────────────────────────────────── */

/**
 * Deja la configuración en un estado del que el POS pueda fiarse.
 *
 * Filtra los bloques esenciales aunque vengan en la lista: la configuración
 * viaja por la base de datos y podría traer «cobrar» de una versión anterior,
 * de una edición a mano o de un error. La comprobación se hace AQUÍ y no solo
 * en la pantalla, porque una validación que solo vive en el formulario es una
 * sugerencia, no una regla.
 */
export function normalizar(cfg) {
  const c = cfg && typeof cfg === 'object' ? cfg : {};
  const densidad = DENSIDADES.some((d) => d.id === c.densidad) ? c.densidad : CONFIG_POR_DEFECTO.densidad;
  const ancho = ANCHOS_PANEL.some((a) => a.id === c.ancho) ? c.ancho : CONFIG_POR_DEFECTO.ancho;
  const caja = CAJAS.some((x) => x.id === c.caja) ? c.caja : CONFIG_POR_DEFECTO.caja;
  const ocultos = Array.isArray(c.ocultos)
    ? c.ocultos.filter((id) => IDS_OCULTABLES.includes(id))
    : [];

  return { densidad, ancho, caja, ocultos };
}

/** Las clases que hay que poner en la raíz del POS. */
export function clasesDePos(cfg) {
  const c = normalizar(cfg);
  const clases = ['posd', `posd-densidad-${c.densidad}`, `posd-caja-${c.caja}`];
  c.ocultos.forEach((id) => clases.push(`posd-sin-${id}`));

  return clases.join(' ');
}

/** Las variables CSS en línea que acompañan a esas clases. */
export function estiloDePos(cfg) {
  const c = normalizar(cfg);
  const dens = DENSIDADES.find((d) => d.id === c.densidad);
  const anch = ANCHOS_PANEL.find((a) => a.id === c.ancho);

  return {
    '--posd-gap': dens.gap,
    '--posd-aside': anch.valor,
  };
}

/** Lee la configuración de empresa del mapa { slug: settings }. */
export function disenoDeEmpresa(ajustesPorSlug) {
  const s = (ajustesPorSlug || {})[SLUG_POS_DESIGNER];
  if (!s) return null;

  return normalizar(s);
}
