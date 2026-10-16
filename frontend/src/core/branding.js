// ══════════════════════════════════════════════════════════════════════════
// branding.js — paleta derivada del color de marca de la empresa.
//
// El color lo elige el cliente en Configuración y puede ser CUALQUIERA: hay
// empresas con blanco puro (#ffffff) y otras con negro. Pintar la cabecera
// con el color a secas y el texto siempre en blanco funciona con un verde
// corporativo y deja una pantalla ILEGIBLE con un blanco: letras blancas
// sobre fondo blanco. Por eso el color no se usa crudo, se deriva:
//
//   · onAccent  — el texto que SÍ se lee encima (blanco o casi negro), según
//                 la luminancia relativa del fondo (criterio WCAG).
//   · accentDeep— una versión más oscura para el degradado y las sombras.
//   · needsEdge — true cuando el color es tan claro que la cabecera se
//                 confundiría con el papel y hace falta una línea que la
//                 separe.
//
// Se calcula acá, sin React y sin CSS, para poder probarlo con números.
// ══════════════════════════════════════════════════════════════════════════

/** Color por defecto del sistema, el mismo que ya usaba la hoja de estilos. */
export const DEFAULT_ACCENT = '#067a6f';

/**
 * Convierte '#abc', '#aabbcc' o 'aabbcc' a {r,g,b} (0-255).
 * Devuelve null si no es un color hexadecimal válido: quien llama decide el
 * respaldo, en vez de recibir un negro silencioso que nadie pidió.
 */
export function parseHex(hex) {
  if (typeof hex !== 'string') return null;
  const s = hex.trim().replace(/^#/, '');
  if (!/^[0-9a-fA-F]+$/.test(s)) return null;
  let full;
  if (s.length === 3) full = s[0] + s[0] + s[1] + s[1] + s[2] + s[2];
  else if (s.length === 6) full = s;
  else return null;
  return {
    r: parseInt(full.slice(0, 2), 16),
    g: parseInt(full.slice(2, 4), 16),
    b: parseInt(full.slice(4, 6), 16),
  };
}

/**
 * Luminancia relativa (WCAG 2.x), de 0 (negro) a 1 (blanco).
 * Es lo que decide si encima va texto claro u oscuro; no confundir con el
 * promedio de los tres canales: el ojo pesa mucho más el verde.
 */
export function luminance(rgb) {
  if (!rgb) return 0;
  const canal = (v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * canal(rgb.r) + 0.7152 * canal(rgb.g) + 0.0722 * canal(rgb.b);
}

/** Contraste WCAG entre dos colores ya parseados (1 a 21). */
export function contrast(rgbA, rgbB) {
  const a = luminance(rgbA);
  const b = luminance(rgbB);
  const claro = Math.max(a, b);
  const oscuro = Math.min(a, b);
  return (claro + 0.05) / (oscuro + 0.05);
}

const BLANCO = { r: 255, g: 255, b: 255 };
const TINTA = { r: 15, g: 23, b: 42 }; // el mismo --text del sistema (#0f172a)

const hex2 = (n) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0');
const toHex = ({ r, g, b }) => `#${hex2(r)}${hex2(g)}${hex2(b)}`;

/** Mezcla dos colores; f=0 devuelve el primero, f=1 el segundo. */
function mezclar(a, b, f) {
  return { r: a.r + (b.r - a.r) * f, g: a.g + (b.g - a.g) * f, b: a.b + (b.b - a.b) * f };
}

/**
 * Paleta lista para pintar, a partir del color de marca de la empresa.
 *
 * @param {string} accent color elegido por el cliente ('#067a6f', '#fff', …)
 * @returns {{accent:string, accentDeep:string, onAccent:string, soft:string,
 *            needsEdge:boolean, isDefault:boolean}}
 */
export function brandTheme(accent) {
  const rgb = parseHex(accent);
  const usable = rgb || parseHex(DEFAULT_ACCENT);
  const lum = luminance(usable);

  // Texto encima. Primero se intenta con los dos colores de la casa —blanco o
  // la tinta del sistema— y se toma el que más contraste dé.
  //
  // Pero con un gris medio NINGUNO de los dos llega al 4.5 que exige la norma
  // (la tinta se queda en 4.46): el texto sería legalmente ilegible. Ahí se
  // escala al extremo puro, negro o blanco. Siempre alcanza: en el peor gris
  // posible el mejor de los dos da 4.58.
  const MINIMO_LEGIBLE = 4.5;
  const conBlanco = contrast(usable, BLANCO);
  const conTinta = contrast(usable, TINTA);
  let onAccent;
  if (Math.max(conBlanco, conTinta) >= MINIMO_LEGIBLE) {
    onAccent = conBlanco >= conTinta ? '#ffffff' : toHex(TINTA);
  } else {
    onAccent = conBlanco >= contrast(usable, { r: 0, g: 0, b: 0 }) ? '#ffffff' : '#000000';
  }

  // Segundo tono del degradado. Un color claro se oscurece para que el
  // degradado se note; uno oscuro se aclara un poco por la misma razón.
  const deep = lum > 0.5 ? mezclar(usable, TINTA, 0.14) : mezclar(usable, BLANCO, 0.16);

  // El mismo color de marca, pero para escribir SOBRE EL PAPEL de la página
  // (etiquetas, el número de la hoja, la opción elegida). El color crudo no
  // sirve: un amarillo o un blanco no se leen sobre blanco. Se oscurece de a
  // poco hasta que contrasta lo suficiente, conservando el tono; si ni el
  // negro puro alcanzara, se queda en la tinta del sistema.
  let ink = usable;
  for (let paso = 0; paso < 20 && contrast(ink, BLANCO) < 4.5; paso++) {
    ink = mezclar(ink, { r: 0, g: 0, b: 0 }, 0.12);
  }
  if (contrast(ink, BLANCO) < 4.5) ink = TINTA;

  return {
    accent: toHex(usable),
    accentDeep: toHex(deep),
    onAccent,
    ink: toHex(ink),
    // Fondo tenue para lo seleccionado (mezcla con blanco, no transparencia,
    // para que no dependa de lo que haya debajo).
    soft: toHex(mezclar(usable, BLANCO, 0.92)),
    // Un blanco o casi blanco se pierde contra el papel de la página.
    needsEdge: lum > 0.82,
    isDefault: !rgb,
  };
}
