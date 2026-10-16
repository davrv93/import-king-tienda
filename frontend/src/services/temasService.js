// ══════════════════════════════════════════════════════════════════════════
// temasService — el modelo de TEMAS del sistema, en un solo sitio.
//
// # EL PROBLEMA QUE RESUELVE
//
// Hasta ahora la lista de temas estaba escrita DOS veces, y las dos no decían
// lo mismo: el selector de la barra lateral ofrecía cinco y la pantalla de
// Configuración tres. Peor: la barra lateral ofrecía «Salvia · minimalista»,
// que NO EXISTE — cero líneas de CSS en toda la hoja. Elegirlo dejaba la
// aplicación en la paleta base, que se parece bastante al tema por defecto,
// así que no fallaba: simplemente no hacía nada, y el usuario se quedaba
// pensando que el tema era así de sutil.
//
// Aquí vive la lista única. Si un tema no está en FAMILIAS, no se ofrece.
//
// # FAMILIA + VARIANTE
//
// Un tema tiene dos capas, y la distinción es lo que permite «instalar» temas
// nuevos sin volver a hornear el frontend:
//
//   · FAMILIA  → el bloque `:root[data-theme="x"]` que vive en styles.css.
//     Define la estructura entera de la paleta. Añadir una familia SÍ exige
//     tocar la hoja de estilos y desplegar.
//   · VARIANTE → un puñado de tokens que se sobrescriben encima de la familia.
//     Es DATO, no CSS: se guarda en los ajustes de la app instalada y se
//     aplica como propiedades personalizadas en línea sobre <html>. Una
//     variante nueva es una fila en la base, no un despliegue.
//
// Se aplican en línea (element.style.setProperty) a propósito: el estilo en
// línea gana a `:root[data-theme="x"]` sin pelear con la especificidad y sin
// un solo `!important`, y quitarlo es tan barato como ponerlo.
// ══════════════════════════════════════════════════════════════════════════

/* ── Familias: SOLO las que tienen CSS de verdad ──────────────────────────── */

export const FAMILIAS = [
  {
    id: 'clinical',
    label: 'Clinical Bento',
    desc: 'Verde, alto contraste, pensado para el turno de día.',
    tono: 'claro',
    muestra: ['#067a6f', '#f4f7fa', '#0f172a'],
  },
  {
    id: 'glass',
    label: 'Glass Calm',
    desc: 'Azul translúcido, superficies suaves.',
    tono: 'claro',
    muestra: ['#5b21b6', '#dde8f8', '#1e1b4b'],
  },
  {
    id: 'elegant',
    label: 'Elegant Dark',
    desc: 'Casi negro con acento dorado, para trabajar de noche.',
    tono: 'oscuro',
    muestra: ['#c8920a', '#14121a', '#f5f3f0'],
  },
  {
    id: 'requiem',
    label: 'Requiem',
    desc: 'Blanco inmaculado con aura carmesí.',
    tono: 'claro',
    muestra: ['#b3122e', '#fbf8f8', '#1a1010'],
  },
  {
    id: 'pharma-violet',
    label: 'Pharma Violet',
    desc: 'Violeta profundo y dorado. Es el de la Tienda de Apps.',
    tono: 'claro',
    muestra: ['#6c2fa0', '#f0edf5', '#1a1025'],
  },
];

export const FAMILIA_POR_DEFECTO = 'clinical';

export function familia(id) {
  return FAMILIAS.find((f) => f.id === id) || null;
}

/* ── Tokens que una variante puede tocar ──────────────────────────────────── */
//
// Deliberadamente CORTO. Dejar abierta la paleta entera suena generoso y
// termina en pantallas ilegibles: texto gris sobre fondo gris, y alguien
// cobrando con eso. Estos son los que cambian el carácter del tema sin poder
// romper el contraste del texto sobre su superficie.

export const TOKENS = [
  { id: '--primary',   label: 'Color principal', tipo: 'color', ayuda: 'Botones, enlaces y elementos activos.' },
  { id: '--primary-2', label: 'Principal claro', tipo: 'color', ayuda: 'Degradados y estados sobre el principal.' },
  { id: '--bg',        label: 'Fondo',           tipo: 'color', ayuda: 'El lienzo de toda la aplicación.' },
  { id: '--panel',     label: 'Tarjetas',        tipo: 'color', ayuda: 'Superficie de paneles y tablas.' },
  { id: '--radius',    label: 'Redondeo',        tipo: 'medida', min: 0, max: 24, unidad: 'px', ayuda: 'Esquinas de tarjetas y botones.' },
];

const IDS_TOKENS = TOKENS.map((t) => t.id);

/* ── Variantes de fábrica ─────────────────────────────────────────────────── */
//
// Las que vienen de casa. El usuario puede además guardar la suya, que se
// almacena igual: un objeto { '--token': 'valor' }.

export const VARIANTES = [
  {
    id: 'original',
    label: 'Original',
    desc: 'El tema tal y como se diseñó.',
    tokens: {},
  },
  {
    id: 'suave',
    label: 'Suave',
    desc: 'Esquinas muy redondeadas y fondo cálido.',
    tokens: { '--radius': '18px', '--bg': '#f7f5f2' },
  },
  {
    id: 'compacto',
    label: 'Compacto',
    desc: 'Esquinas rectas. Cabe más en pantalla.',
    tokens: { '--radius': '4px' },
  },
  {
    id: 'alto-contraste',
    label: 'Alto contraste',
    desc: 'Fondo blanco y principal más oscuro. Pensado para pantallas con reflejo.',
    tokens: { '--bg': '#ffffff', '--panel': '#ffffff', '--primary': '#1d4ed8', '--primary-2': '#2563eb' },
  },
  {
    id: 'noche',
    label: 'Noche',
    desc: 'Rebaja el brillo del fondo sin cambiar de familia.',
    tokens: { '--bg': '#eceff3', '--panel': '#f8fafc' },
  },
];

export function variante(id) {
  return VARIANTES.find((v) => v.id === id) || VARIANTES[0];
}

/* ── Aplicar y quitar ─────────────────────────────────────────────────────── */

/**
 * Deja solo los tokens permitidos y con un valor que parezca lo que dice ser.
 *
 * No es paranoia: estos valores viajan desde la base de datos y acaban dentro
 * de una propiedad CSS. Un valor con `;` o `}` podría cerrar la declaración y
 * escribir CSS arbitrario. Se aceptan colores y medidas, nada más.
 */
export function sanearTokens(tokens) {
  const limpio = {};
  if (!tokens || typeof tokens !== 'object') return limpio;

  for (const [clave, valor] of Object.entries(tokens)) {
    if (!IDS_TOKENS.includes(clave)) continue;
    const v = String(valor).trim();
    if (v === '' || v.length > 40) continue;
    const esColor  = /^#[0-9a-f]{3,8}$/i.test(v) || /^rgba?\([\d\s.,%]+\)$/i.test(v);
    const esMedida = /^-?\d{1,3}(\.\d+)?(px|rem|em|%)$/.test(v);
    if (esColor || esMedida) limpio[clave] = v;
  }
  return limpio;
}

/**
 * Aplica familia + tokens a <html>. Pasar `null` como familia deja la que haya.
 *
 * Quita SIEMPRE los tokens de la vez anterior antes de poner los nuevos: sin
 * eso, cambiar de una variante con cinco tokens a una con dos dejaría los tres
 * sobrantes pegados, y el resultado no sería ninguna de las dos.
 */
export function aplicarTema(familiaId, tokens) {
  if (typeof document === 'undefined') return;
  const raiz = document.documentElement;

  if (familiaId && familia(familiaId)) {
    raiz.dataset.theme = familiaId;
  }

  IDS_TOKENS.forEach((id) => raiz.style.removeProperty(id));
  const limpio = sanearTokens(tokens);
  Object.entries(limpio).forEach(([k, v]) => raiz.style.setProperty(k, v));
}

/** Deja la pantalla como si nunca se hubiera aplicado una variante. */
export function limpiarVariante() {
  if (typeof document === 'undefined') return;
  IDS_TOKENS.forEach((id) => document.documentElement.style.removeProperty(id));
}

/* ── COMPOSICIÓN: dónde va cada cosa ──────────────────────────────────────── */
//
// Un tema que solo cambia colores es una paleta. Esto es lo que lo convierte en
// tema: de qué lado está el menú, cuánto ocupa, si la barra superior acompaña
// al desplazamiento y si el contenido va a sangre o en una columna legible.
//
// Se aplica con clases y variables sobre el armazón, igual que el diseñador del
// POS. El armazón es `display:flex` y el ancho del menú ya era una variable,
// así que recomponerlo no exige reescribir una sola vista.
//
// La composición viene SIEMPRE de la empresa, aunque los colores sean una
// elección personal. El motivo es el mismo del POS: dónde está el menú es
// disposición de la casa, y que cada quien mueva la suya convierte cualquier
// instrucción por teléfono («dale al botón de arriba a la izquierda») en una
// conversación imposible.

export const LADOS = [
  { id: 'izquierda', label: 'A la izquierda', desc: 'Lo de siempre.' },
  { id: 'derecha',   label: 'A la derecha',   desc: 'Para zurdos o pantallas anchas.' },
  { id: 'arriba',    label: 'Arriba',         desc: 'Barra horizontal resumida. Devuelve todo el ancho al trabajo; el menú se desplaza de lado si no cabe.' },
];

/** ¿El menú va en horizontal? Entonces el ancho no significa nada. */
export function menuArriba(comp) {
  return normalizarComposicion(comp).lado === 'arriba';
}

export const ANCHOS_MENU = [
  { id: 'estrecho', label: 'Estrecho', valor: '190px', desc: 'Menos menú, más trabajo.' },
  { id: 'normal',   label: 'Normal',   valor: '232px', desc: 'El de fábrica.' },
  { id: 'amplio',   label: 'Amplio',   valor: '280px', desc: 'Etiquetas largas sin cortar.' },
  { id: 'iconos',   label: 'Solo iconos', valor: '62px', desc: 'El menú se reduce a su fila de iconos.' },
];

export const BARRAS = [
  { id: 'fija',    label: 'Fija',    desc: 'Acompaña al desplazamiento. Lo de siempre.' },
  { id: 'suelta',  label: 'Suelta',  desc: 'Se va al desplazar y deja más alto útil.' },
  { id: 'oculta',  label: 'Oculta',  desc: 'Sin barra superior. Máximo espacio.' },
];

export const LIENZOS = [
  { id: 'completo', label: 'A sangre',  desc: 'El contenido ocupa todo el ancho.' },
  { id: 'centrado', label: 'Centrado',  desc: 'Columna legible en pantallas muy anchas.' },
];

export const COMPOSICION_POR_DEFECTO = {
  lado: 'izquierda',
  menu: 'normal',
  barra: 'fija',
  lienzo: 'completo',
};

/** Deja la composición en algo de lo que el armazón pueda fiarse. */
export function normalizarComposicion(c) {
  const v = c && typeof c === 'object' ? c : {};
  const uno = (lista, val, porDefecto) => (lista.some(x => x.id === val) ? val : porDefecto);

  return {
    lado:   uno(LADOS,       v.lado,   COMPOSICION_POR_DEFECTO.lado),
    menu:   uno(ANCHOS_MENU, v.menu,   COMPOSICION_POR_DEFECTO.menu),
    barra:  uno(BARRAS,      v.barra,  COMPOSICION_POR_DEFECTO.barra),
    lienzo: uno(LIENZOS,     v.lienzo, COMPOSICION_POR_DEFECTO.lienzo),
  };
}

/** Clases para el div del armazón. */
export function clasesDeArmazon(comp) {
  const c = normalizarComposicion(comp);

  return [
    'tema-comp',
    `tema-menu-${c.lado}`,
    `tema-menu-${c.menu}`,
    `tema-barra-${c.barra}`,
    `tema-lienzo-${c.lienzo}`,
  ].join(' ');
}

/** Variables CSS que acompañan a esas clases. */
export function estiloDeArmazon(comp) {
  const c = normalizarComposicion(comp);
  const ancho = ANCHOS_MENU.find(a => a.id === c.menu);

  return { '--sidebar': ancho.valor };
}

/* ── Previsualización de la composición ───────────────────────────────────── */
//
// Los colores se previsualizan solos: `aplicarTema` escribe propiedades en
// línea sobre <html> y la pantalla entera cambia al instante. La composición no
// puede hacer lo mismo: sus clases van en el div del armazón, que lo pinta
// React, y cualquier repintado borraría lo que escribiéramos a mano.
//
// Así que se avisa por evento y el armazón lo recoge en su estado. Sin esto,
// elegir «menú a la derecha» no cambiaba absolutamente nada hasta guardar —y
// como guardar la composición exige el botón de empresa, quien pulsara
// «aplicar para mí» se quedaba mirando una pantalla idéntica sin entender por
// qué. Que no pase nada al elegir una opción es indistinguible de que esté roto.

export const EVENTO_PREVIA = 'tema:previa';

/** Anuncia una composición para previsualizar. `null` vuelve a la guardada. */
export function previsualizarComposicion(comp) {
  if (typeof window === 'undefined') return;
  try {
    window.dispatchEvent(new CustomEvent(EVENTO_PREVIA, {
      detail: comp ? normalizarComposicion(comp) : null,
    }));
  } catch { /* noop */ }
}

/* ── Configuración de EMPRESA ─────────────────────────────────────────────── */
//
// Vive en los ajustes de la app instalada (`core_app_installations.settings`),
// que es por EMPRESA. No en app_state, que es por USUARIO: un tema que el
// dueño pone para su negocio y que sus cajeros no ven no es un tema de la
// empresa, es una preferencia suya.

export const SLUG_TEMAS = 'temas';

/**
 * Lee la config de empresa del mapa { slug: settings }.
 *
 * Recibe el MAPA, no la lista de apps. La primera versión recibía la lista y
 * hacía `apps.find(a => a.slug === …)`, pero el hook que se le pasaba devuelve
 * SLUGS (cadenas), no objetos: el find era siempre undefined y el tema de la
 * empresa no se aplicaba nunca. No fallaba, no avisaba y en pantalla se veía
 * un tema perfectamente correcto — el de fábrica.
 */
export function temaDeEmpresa(ajustesPorSlug) {
  const s = (ajustesPorSlug || {})[SLUG_TEMAS] || {};
  // La composición cuenta como configuración: si solo se cambió de lado el
  // menú, sin tocar un color, esto tiene que devolver algo o el cambio se
  // guardaría bien y no se vería nunca.
  if (!s.familia && !s.tokens && !s.composicion) return null;

  return {
    familia: familia(s.familia) ? s.familia : null,
    variante: s.variante || 'original',
    tokens: sanearTokens(s.tokens),
    // La composición NO depende de `forzar`: es disposición de la casa, como
    // el diseño del POS, y se aplica siempre que la empresa la haya definido.
    composicion: s.composicion ? normalizarComposicion(s.composicion) : null,
    // Con `forzar` el tema de la empresa manda sobre la elección personal.
    // Por defecto NO: quitarle a un cajero el tema que eligió, sin avisar y
    // sin poder volver, es una mala forma de estrenar una función.
    forzar: s.forzar === true,
  };
}
