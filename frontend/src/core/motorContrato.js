// ═══════════════════════════════════════════════════════════════════════════
// CONTRATO DE LA MARCA DE MOTOR
//
// Hoy la tabla `sales` NO tiene ninguna columna que diga qué motor creó cada
// venta. Se está añadiendo en paralelo. Este fichero existe para que, cuando
// esa marca quede fijada, cambiar el panel entero sea tocar el objeto MARCA de
// aquí abajo y nada más. No pongas el nombre de la columna en ningún otro
// sitio: si aparece disperso por las vistas, el día del cambio se olvida uno.
//
// ── LA REGLA QUE GOBIERNA ESTE FICHERO ────────────────────────────────────
// Mientras `MARCA.disponible` sea false, el panel NO PINTA NÚMEROS DE VENTAS
// POR MOTOR. Pinta «aún no hay ventas marcadas por motor».
//
// Un cero no es un dato: un cero en «ventas por Go» se lee como «el motor Go
// no vendió nada» cuando lo que pasa de verdad es «nadie sabe todavía quién
// vendió qué». Las dos frases llevan a decisiones opuestas. Por eso la falta
// de marca se dice con palabras y nunca con un 0.
// ═══════════════════════════════════════════════════════════════════════════

// ── QUIÉN VE LOS NÚMEROS DE LA PRUEBA ─────────────────────────────────────
// La comparativa PHP↔Go es instrumental de una migración en curso, no un
// informe de negocio: dice cuántas ventas hizo cada motor mientras se decide
// si el nuevo se queda.
//
// Estaba detrás de `isAdmin`, y eso NO era una puerta: Botica Lima tiene SEIS
// usuarios con rol admin (comprobado el 12-09-2026), así que cinco personas
// ajenas a la prueba veían «Ventas de Go: 3» y lo leían como un dato de la
// botica, cuando es el marcador de un experimento.
//
// Deliberadamente NO gobierna el interruptor de arriba. Ése es el control de
// emergencia para apagar el motor, y si esta comprobación fallara alguna vez
// —otra instancia, otro correo, un usuario renombrado— dejaría a TODO el mundo
// sin poder apagarlo con prisa. Esconder un informe es barato; esconder el
// freno, no.
export const OBSERVADORES_DE_LA_PRUEBA = ['davrv93'];

// ── CORRECCIONES YA DESPLEGADAS ───────────────────────────────────────────
// El bloque «¿Hay algo roto?» mira una franja del PASADO. Sin esto, un fallo
// arreglado hace dos horas sigue acusando al motor nuevo cada vez que alguien
// consulta la mañana de ayer, y no hay forma de distinguir «esto está roto» de
// «esto estuvo roto».
//
// LA REGLA: una corrección sólo tapa lo que ocurrió ANTES de desplegarla.
// Si el fallo vuelve a aparecer en una hora POSTERIOR al despliegue, la tabla
// no lo tacha: lo señala más fuerte, porque un arreglo que no arregló es peor
// que un fallo conocido. Por eso `desplegado` es el momento del DESPLIEGUE y
// no el del commit: el código en git no arregla nada en producción.
//
// La comparación es de fecha (texto ISO, ordenable) y hora (entero), nunca con
// `Date`: en este proyecto las horas son de pared de Lima y el navegador puede
// estar en cualquier sitio. Ya nos costó cinco horas de desfase una vez.
export const CORRECCIONES = [
  {
    id: 'apphub-403-falso',
    titulo: '403 falso del AppHub',
    detalle: 'Un fallo de la consulta se contestaba como «la app no está instalada», ' +
             'con un 403 que nginx no reenvía a PHP y que por eso llegaba al navegador.',
    // `desplegado: null` = arreglado en el código pero AÚN NO en producción.
    // Se rellena el día que se hornea el pod, no antes.
    desplegado: null,
    // Sólo las del AppHub que fallan con 403 y que PHP NO reproduce. Las que
    // también pasan en PHP son apps de verdad no instaladas (geomarket-google
    // en Botica Lima): ésas no las arregló nadie y no se pueden tachar.
    cubre: (f) => /^\/api\/apphub\/apps\//.test(String(f?.ruta || '')) &&
                  String(f?.codigo) === '403' && !Number(f?.en_php),
  },
];

// estadoDeCorreccion decide qué enseñar en una fila de la tabla de fallos.
// Devuelve null si nadie ha tocado ese fallo — que es el caso normal.
export function estadoDeCorreccion(fila, franja) {
  const c = CORRECCIONES.find((x) => { try { return x.cubre(fila); } catch { return false; } });
  if (!c) return null;
  if (!c.desplegado) return { estado: 'sin-desplegar', correccion: c };

  const horas = String(fila?.horas || '')
    .split(/[^0-9]+/).filter(Boolean).map(Number);
  const ultima = horas.length ? Math.max(...horas) : null;
  const dia = String(franja?.fecha || '');

  // Sin fecha o sin horas no se puede afirmar nada: no se tacha.
  if (!dia || ultima === null) return { estado: 'sin-desplegar', correccion: c };

  if (dia < c.desplegado.fecha) return { estado: 'corregido', correccion: c };
  if (dia > c.desplegado.fecha) return { estado: 'reaparece', correccion: c };
  return ultima < c.desplegado.hora
    ? { estado: 'corregido', correccion: c }
    : { estado: 'reaparece', correccion: c };
}


export function veLaComparativaDeMotores(usuario) {
  if (!usuario) return false;
  const candidatos = [usuario.email, usuario.username, usuario.name]
    .map(v => String(v || '').trim().toLowerCase())
    .filter(Boolean);
  // En Botica Lima la columna `email` no guarda un correo, guarda el literal
  // «davrv93». Se aceptan las dos formas —«davrv93» y «davrv93@loquesea»— y
  // nada más: nunca una coincidencia parcial, que dejaría entrar a «davrv930».
  return OBSERVADORES_DE_LA_PRUEBA.some(id =>
    candidatos.some(c => c === id || c.startsWith(id + '@')));
}

export const MARCA = {
  // `disponible` significa «el contrato está FIJADO», no «la columna ya existe
  // en esta instancia». Lo segundo lo decide `hayMarcaEnRespuesta()` mirando lo
  // que contesta la API, y es la comprobación que de verdad impide el cero
  // falso: la migración se aplica instancia por instancia, y el pod deja de
  // marcar en silencio mientras no haya pasado.
  disponible: true,

  // Fijado el 11-09-2026. Fuentes del contrato, las dos con el mismo texto:
  //   laravel/database/migrations/2026_09_11_000200_add_motor_to_sales.php
  //   esqueleto-demo/pod/interno/api/motor.go  (MotorGo / MotorPHP)
  // `varchar(8) NULL`, con índice parcial (company_id, motor, created_at)
  // WHERE motor IS NOT NULL — el panel sólo pregunta por las marcadas.
  columna: 'motor',

  // Nombre del campo tal y como viaja en el JSON de la API.
  campoApi: 'motor',

  // Mismo vocabulario que la cabecera `X-Pjg-Motor` de nginx, a propósito: una
  // sola palabra para la base de datos, la cabecera y esta pantalla.
  valores: {
    go: 'go',
    php: 'php',
  },
};

/** Claves internas del panel. No cambian aunque cambie el contrato. */
export const MOTORES = ['go', 'php'];

export const ETIQUETA_MOTOR = {
  go: 'Motor Go',
  php: 'PHP',
  respaldo: 'PHP de respaldo',
  desconocido: 'Sin marcar',
};

/** Color de serie por motor. Paleta categórica ya validada en styles.css. */
export const COLOR_MOTOR = {
  go: 'var(--viz-2)',        // naranja — el motor nuevo, el que se vigila
  php: 'var(--viz-1)',       // azul — la referencia conocida
  respaldo: 'var(--viz-3)',  // aqua — Go no supo y contestó PHP
};

/**
 * Traduce el valor crudo de la marca a la clave interna del panel.
 *
 * Devuelve 'desconocido' para cualquier cosa que no reconozca —incluido null—
 * porque una venta sin marca NO es una venta de PHP. El contrato lo dice en
 * mayúsculas: NULL significa «no se sabe», y cubre tres casos distintos (venta
 * anterior a la migración, instancia sin migrar, y fila creada por un
 * importador o un comando de consola, que no marcan a propósito). Meter esos
 * NULL en el montón de PHP arrastraría el histórico entero al motor viejo y
 * haría creer que el nuevo no se usa.
 */
export function motorDeVenta(valorCrudo) {
  if (!MARCA.disponible) return 'desconocido';
  const v = String(valorCrudo ?? '').trim().toLowerCase();
  if (!v) return 'desconocido';
  if (v === String(MARCA.valores.go).toLowerCase()) return 'go';
  if (v === String(MARCA.valores.php).toLowerCase()) return 'php';
  return 'desconocido';
}

/**
 * ¿Puede el panel enseñar cifras de ventas por motor?
 *
 * Hacen falta DOS cosas a la vez, y a propósito:
 *   1. que el contrato esté fijado aquí arriba (`MARCA.disponible`), y
 *   2. que la respuesta de la API traiga de verdad el campo.
 *
 * Con una sola no basta. Si el backend contesta con el campo a null para todas
 * las filas —porque la columna se creó pero nadie la rellena todavía— el panel
 * enseñaría 0 y 0, que es exactamente el cero falso que este fichero existe
 * para impedir. Y si alguien pone `disponible: true` antes de tiempo, la
 * comprobación de la respuesta lo frena igual.
 */
export function hayMarcaEnRespuesta(resumen) {
  if (!MARCA.disponible) return false;
  if (!resumen || typeof resumen !== 'object') return false;
  if (resumen.marca_disponible === false) return false;
  const total = Number(resumen.ventas_marcadas ?? NaN);
  return Number.isFinite(total) && total > 0;
}

// ═══════════════════════════════════════════════════════════════════════════
// ESTADÍSTICA
// ═══════════════════════════════════════════════════════════════════════════

/**
 * Intervalo de Wilson al 95 %.
 *
 * Es LA pieza que hace justa la comparación, y por eso vive aquí y no dentro
 * de la vista. Si Go hizo 40 ventas y PHP 400, sus dos ratios NO son
 * comparables tal cual: el de 40 se mueve mucho más por azar. Wilson pone a
 * cada ratio su margen de error, y así «97,5 % contra 98,9 %» se lee como lo
 * que es —dos medidas que se solapan— en vez de como una derrota del motor
 * nuevo.
 *
 * Wilson y no la fórmula normal de toda la vida porque aquí los ratios viven
 * pegados al 100 % y con muestras pequeñas; la normal da intervalos que se
 * salen del 0-100 % y que en el caso de 0 fallos tienen anchura cero, que es
 * justo la mentira que no queremos.
 *
 * @returns {{p:number, bajo:number, alto:number, medio:number}|null} en tanto
 *   por uno, o null si no hay ni un intento (sin denominador no hay ratio).
 */
export function wilson(exitos, intentos, z = 1.96) {
  const n = Number(intentos) || 0;
  const k = Number(exitos) || 0;
  if (n <= 0) return null;
  const p = k / n;
  const z2 = z * z;
  const denom = 1 + z2 / n;
  const centro = (p + z2 / (2 * n)) / denom;
  const semi = (z / denom) * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n));
  return {
    p,
    medio: centro,
    bajo: Math.max(0, centro - semi),
    alto: Math.min(1, centro + semi),
  };
}

/**
 * Compara dos ratios y dice si la diferencia se sostiene o es ruido.
 *
 * Criterio deliberadamente conservador: si los dos intervalos se solapan, el
 * veredicto es 'no_concluyente'. Solapar no demuestra que sean iguales, pero
 * NO solapar sí es motivo suficiente para mirar; y este panel existe para
 * decidir si se apaga un interruptor, no para publicar un artículo.
 *
 * @returns {{diferencia_pp:number|null, veredicto:'sin_datos'|'muestra_corta'|'no_concluyente'|'go_peor'|'go_mejor', a, b}}
 */
export function compararRatios(go, php, minimoMuestra = 30) {
  const a = wilson(go?.exitos, go?.intentos);
  const b = wilson(php?.exitos, php?.intentos);
  if (!a || !b) return { diferencia_pp: null, veredicto: 'sin_datos', a, b };
  const diferencia_pp = (a.p - b.p) * 100;
  if ((Number(go?.intentos) || 0) < minimoMuestra) {
    return { diferencia_pp, veredicto: 'muestra_corta', a, b };
  }
  if (a.alto < b.bajo) return { diferencia_pp, veredicto: 'go_peor', a, b };
  if (a.bajo > b.alto) return { diferencia_pp, veredicto: 'go_mejor', a, b };
  return { diferencia_pp, veredicto: 'no_concluyente', a, b };
}

export const pct = (x, dec = 1) =>
  x == null || !Number.isFinite(x) ? '—' : `${(x * 100).toFixed(dec)} %`;

export const pp = (x, dec = 1) =>
  x == null || !Number.isFinite(x) ? '—' : `${x > 0 ? '+' : ''}${x.toFixed(dec)} pp`;
