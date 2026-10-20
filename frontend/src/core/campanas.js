// ═══════════════════════════════════════════════════════════════════════════
// Campañas de marca (app «campanas» del Hub) — ayudas puras, sin React.
//
// Una campaña agrupa las órdenes de una marca que llega en una fecha (Armaf,
// Hawas…). Aquí viven la paleta de colores (nombres de token, nunca un
// hexadecimal), el texto del rango de fechas y el agrupado de una lista de
// órdenes por campaña. Lo usan Órdenes y la pantalla Campañas.
// ═══════════════════════════════════════════════════════════════════════════

/** Paleta: mismos nombres que acepta el backend (Campanas::COLORES). */
export const CAMPANA_COLORES = ['primary', 'info', 'success', 'warning', 'danger', 'yape', 'plin', 'muted'];

export const CAMPANA_COLOR_ETIQUETAS = {
  primary: 'Marca', info: 'Azul', success: 'Verde', warning: 'Ámbar',
  danger: 'Rojo', yape: 'Morado', plin: 'Celeste', muted: 'Gris',
};

/** Clase de color de la etiqueta; lo que no es de la paleta sale en gris. */
export function claseColor(color) {
  return `cmp-color-${CAMPANA_COLORES.includes(color) ? color : 'muted'}`;
}

/** «12 oct» a partir de AAAA-MM-DD (sin zona horaria: la fecha es la fecha). */
export function fechaCorta(iso) {
  if (!iso) return '';
  const [a, m, d] = String(iso).slice(0, 10).split('-').map(Number);
  if (!a || !m || !d) return '';
  return new Date(a, m - 1, d).toLocaleDateString('es-PE', { day: 'numeric', month: 'short' }).replace('.', '');
}

/** Rango legible de una campaña: «12 oct – 19 oct», «desde 20 oct». */
export function etiquetaRango(c) {
  if (!c?.fecha_inicio) return '';
  const ini = fechaCorta(c.fecha_inicio);
  if (!c.fecha_fin) return `desde ${ini}`;
  return `${ini} – ${fechaCorta(c.fecha_fin)}`;
}

/** Estado que se muestra, con su tono de badge. `hoy` se pasa para poder probarlo. */
export function estadoCampana(c, hoy = new Date().toISOString().slice(0, 10)) {
  if (!c) return { label: '', tone: 'neutral' };
  if (c.estado === 'cerrada') return { label: 'Cerrada', tone: 'neutral' };
  if (c.fecha_inicio > hoy) return { label: 'Por empezar', tone: 'info' };
  if (c.fecha_fin && c.fecha_fin < hoy) return { label: 'Vencida', tone: 'warning' };
  return c.actual ? { label: 'Actual', tone: 'success' } : { label: 'Abierta', tone: 'success' };
}

/** Texto de la opción del selector: «Armaf octubre · 12 oct – 19 oct · cerrada». */
export function etiquetaOpcion(c) {
  const partes = [c.nombre, etiquetaRango(c)];
  if (c.estado === 'cerrada') partes.push('cerrada');
  return partes.filter(Boolean).join(' · ');
}

/**
 * Agrupa las órdenes de la lista por campaña, en el orden en que aparecen.
 * Devuelve [{ clave, campana|null, items, n, total }]. El subtotal es de las
 * órdenes listadas (la página que se ve), no de toda la campaña.
 */
export function agruparPorCampana(items = []) {
  const grupos = [];
  const porClave = new Map();
  for (const x of items) {
    const clave = x?.campana?.id ? String(x.campana.id) : 'sin';
    let g = porClave.get(clave);
    if (!g) {
      g = { clave, campana: x?.campana || null, items: [], n: 0, total: 0 };
      porClave.set(clave, g);
      grupos.push(g);
    }
    g.items.push(x);
    g.n += 1;
    g.total += Number(x?.total || 0);
  }
  return grupos;
}
