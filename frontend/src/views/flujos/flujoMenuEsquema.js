// Pasos de los MENÚS por flujo — lógica pura, sin JSX. Espejo de
// pkg/flow/service/flow_menu.go de evolution-go:
//   · menu: menú numerado en texto («*1.* Horario»), sin el tope de 10 de la
//     lista de WhatsApp. Es el formato «texto» del menú clásico.
//   · consulta: una acción que resuelve el pod con la misma función del menú
//     clásico (stock, horario, pedido, opciones del asistente de gerencia).
// flujoEsquema.js delega aquí; este módulo no lo importa (sin ciclos).

export const TIPOS_MENU = {
  menu:     { icon: '🔢', label: 'Menú numerado' },
  consulta: { icon: '🔎', label: 'Consulta al sistema' },
};

export const MENU_MAX_OPCIONES = 30;

// Lista cerrada: lo que el pod sabe resolver. «gerencia:N» = opción N del
// asistente de gerencia (1-12).
export const CONSULTAS = [
  ['horario', 'Horario de atención'],
  ['stock', 'Stock de un producto'],
  ['pedido', 'Tomar un pedido'],
  ['gerencia', 'Asistente de gerencia (texto libre)'],
  ['gerencia:1', 'Gerencia · Ventas de hoy'],
  ['gerencia:2', 'Gerencia · Caja'],
  ['gerencia:3', 'Gerencia · Stock de un producto'],
  ['gerencia:4', 'Gerencia · Quiebres y por vencer'],
  ['gerencia:5', 'Gerencia · Últimos comprobantes'],
  ['gerencia:6', 'Gerencia · Ventas de la semana'],
  ['gerencia:7', 'Gerencia · Números autorizados'],
  ['gerencia:8', 'Gerencia · Reportes'],
  ['gerencia:9', 'Gerencia · Cotización'],
  ['gerencia:10', 'Gerencia · Consulta extra 1'],
  ['gerencia:11', 'Gerencia · Consulta extra 2'],
  ['gerencia:12', 'Gerencia · Consulta extra 3'],
];

const CONSULTA_OK = new Set(CONSULTAS.map(([id]) => id));

export const esTipoMenu = (tipo) => tipo === 'menu' || tipo === 'consulta';

const cabe = (s, max) => [...String(s || '').trim()].length <= max;

export function pasoVacioMenu(tipo, base) {
  if (tipo === 'menu') return { ...base, texto: '¿En qué te ayudo?', opciones: [{ id: 'op1', etiqueta: 'Opción 1', ir_a: '' }], defecto: '' };
  return { ...base, accion: 'horario', dato: '' };
}

export function etiquetaConsulta(accion) {
  return (CONSULTAS.find(([id]) => id === accion) || [])[1] || accion || '…';
}

export function resumenMenu(p) {
  if (p.tipo === 'consulta') return `Consulta: ${etiquetaConsulta(p.accion)}`;
  return `${p.texto || '…'} [${(p.opciones || []).length} opciones numeradas]`;
}

// validarPasoMenu empuja en `fallos` con los mismos textos que el motor.
// `irA(clave, donde)` es el de validarDefLocal (avisa de destinos rotos).
export function validarPasoMenu(p, donde, fallos, irA) {
  if (p.tipo === 'consulta') {
    if (!CONSULTA_OK.has(p.accion)) fallos.push(`${donde} con consulta desconocida «${p.accion || ''}».`);
    if (!cabe(p.dato, 500)) fallos.push(`${donde} con dato de más de 500 caracteres.`);
    irA(p.siguiente, donde);
    return;
  }
  if (!String(p.texto || '').trim()) fallos.push(`${donde} sin texto.`);
  if (!cabe(p.texto, 1000)) fallos.push(`${donde} con texto de más de 1000 caracteres.`);
  if (!cabe(p.pie, 300)) fallos.push(`${donde} con pie de más de 300 caracteres.`);
  const ops = p.opciones || [];
  if (ops.length < 1 || ops.length > MENU_MAX_OPCIONES) fallos.push(`${donde} lleva de 1 a ${MENU_MAX_OPCIONES} opciones.`);
  const ids = new Set();
  for (const o of ops) {
    const id = String(o.id || '').trim();
    if (!id || !String(o.etiqueta || '').trim()) { fallos.push(`${donde} tiene opción sin id o etiqueta.`); continue; }
    if (ids.has(id)) fallos.push(`${donde} repite el id de opción «${id}».`);
    ids.add(id);
    if (!cabe(o.etiqueta, 60)) fallos.push(`Opción «${id}» de ${donde} con etiqueta de más de 60 caracteres.`);
    if (!o.ir_a) fallos.push(`Opción «${id}» de ${donde} sin destino.`);
    irA(o.ir_a, donde);
  }
  irA(p.defecto, donde);
}

export function idOpcionMenuLibre(ops) {
  let n = (ops || []).length + 1;
  while ((ops || []).some(o => o.id === `op${n}`)) n++;
  return `op${n}`;
}

// conectarMenu: como conectarSalida, para el menú numerado (sus opciones) y la
// consulta (su «siguiente»).
export function conectarMenu(paso, destino, { crearOpcion = false } = {}) {
  if (paso.tipo === 'consulta') return paso.siguiente ? null : { ...paso, siguiente: destino };
  const ops = paso.opciones || [];
  const i = ops.findIndex(o => !o.ir_a);
  if (i >= 0) return { ...paso, opciones: ops.map((o, j) => (j === i ? { ...o, ir_a: destino } : o)) };
  if (!crearOpcion || ops.length >= MENU_MAX_OPCIONES) return null;
  return { ...paso, opciones: [...ops, { id: idOpcionMenuLibre(ops), etiqueta: `Opción ${ops.length + 1}`, ir_a: destino }] };
}

// textoMenuNumerado: cómo lo verá el cliente (mismo formato que el motor).
export function textoMenuNumerado(p) {
  const cab = p.icono && !String(p.texto || '').startsWith(p.icono) ? `${p.icono} ${p.texto || ''}` : (p.texto || '');
  const l = [cab, ''];
  (p.opciones || []).forEach((o, i) => l.push(`*${i + 1}.* ${o.etiqueta}`));
  l.push('', String(p.pie || '').trim() || '_Responde con el número de la opción._');
  return l.join('\n');
}
