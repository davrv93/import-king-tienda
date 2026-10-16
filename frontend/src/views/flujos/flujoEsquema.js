// Esquema de flujos conversacionales — lógica pura, sin JSX.
// Espejo de pkg/flow/service: las mismas reglas en cliente para avisar antes
// de guardar. La verdad final la dice el motor al activar.

import { TIPOS_MENU, esTipoMenu, pasoVacioMenu, resumenMenu, validarPasoMenu, conectarMenu } from './flujoMenuEsquema.js';

export const TIPOS_PASO = {
  mensaje:   { icon: '💬', label: 'Mensaje' },
  botones:   { icon: '🔘', label: 'Botones' },
  lista:     { icon: '📋', label: 'Lista' },
  encuesta:  { icon: '🗳️', label: 'Encuesta' },
  espera:    { icon: '✋', label: 'Espera respuesta' },
  condicion: { icon: '🔀', label: 'Condición' },
  ia_gemini: { icon: '🤖', label: 'IA Gemini' },
  correo:    { icon: '✉️', label: 'Correo' },
  reporte:   { icon: '📊', label: 'Reporte' },
  webhook:   { icon: '🔗', label: 'Webhook / n8n' },
  humano:    { icon: '🧑‍💼', label: 'Derivar a persona' },
  pedido:    { icon: '🛒', label: 'Tomar pedido' },
  ...TIPOS_MENU, // menús por flujo: menú numerado y consulta (flujoMenuEsquema.js)
};

export const REPORTES_CONOCIDOS = ['ventas_hoy', 'cuentas_por_pagar'];

const CLAVE_OK = /^[a-z0-9_]{1,60}$/;

// Topes de WhatsApp para encuestas nativas (espejo de flow_encuesta.go).
export const ENCUESTA_MIN_OPCIONES = 2;
export const ENCUESTA_MAX_OPCIONES = 12;
const normal = (s) => String(s || '').trim().toLowerCase().replace(/\s+/g, ' ');

// Topes de WhatsApp (espejo del motor): lo que los pasa no se pinta entero.
const cabe = (s, max) => [...String(s || '').trim()].length <= max;

export function pasoVacio(tipo, clave) {
  const base = { clave, tipo, texto: '', icono: '', titulo: '', pie: '', siguiente: '' };
  if (esTipoMenu(tipo)) return pasoVacioMenu(tipo, base);
  if (tipo === 'botones') return { ...base, botones: [{ id: 'op1', etiqueta: 'Opción 1', ir_a: '' }], respaldo: '' };
  if (tipo === 'encuesta') return { ...base, texto: '', mensaje_error: '', opciones: [{ id: 'op1', etiqueta: 'Sí', ir_a: '' }, { id: 'op2', etiqueta: 'No', ir_a: '' }] };
  if (tipo === 'lista') return { ...base, texto_boton: '', respaldo: '', secciones: [{ titulo: '', filas: [{ id: 'fila1', titulo: 'Opción 1', descripcion: '', ir_a: '' }] }] };
  if (tipo === 'espera') return { ...base, variable: 'respuesta', validacion: 'texto', reintentos: 2, mensaje_error: '' };
  if (tipo === 'condicion') return { ...base, texto: '', reglas: [{ variable: '', es: '', ir_a: '' }], defecto: '' };
  if (tipo === 'ia_gemini') return { ...base, prompt_sistema: '', prompt: '', variable_salida: '', max_tokens: 0 };
  if (tipo === 'correo') return { ...base, para: '', asunto: '', cuerpo: '' };
  if (tipo === 'reporte') return { ...base, reporte_id: 'ventas_hoy', formato: 'texto' };
  if (tipo === 'webhook') return { ...base, url: '', metodo: 'POST', secreto: '', timeout_segs: 0 };
  if (tipo === 'humano' || tipo === 'pedido') return { ...base, mensaje: '' };
  return base;
}

export function resumenPaso(p) {
  if (!p) return '';
  if (esTipoMenu(p.tipo)) return resumenMenu(p);
  if (p.tipo === 'botones') return `${p.texto || '…'} [${(p.botones || []).map(o => o.etiqueta || '…').join(' | ')}]`;
  if (p.tipo === 'lista') {
    const n = (p.secciones || []).reduce((a, s) => a + (s.filas || []).length, 0);
    return `${p.texto || '…'} [${n} en lista]`;
  }
  if (p.tipo === 'encuesta') return `${p.texto || '…'} [${(p.opciones || []).map(o => o.etiqueta || '…').join(' | ')}]`;
  if (p.tipo === 'espera') return `Guarda ${p.variable || '…'} (${p.validacion || 'texto'})`;
  if (p.tipo === 'condicion') return `${(p.reglas || []).length} regla(s)`;
  if (p.tipo === 'ia_gemini') return `IA: ${(p.prompt || '…').slice(0, 80)}`;
  if (p.tipo === 'correo') return `Correo a ${p.para || '…'}: ${p.asunto || '…'}`;
  if (p.tipo === 'reporte') return `Reporte ${p.reporte_id || '…'} (${p.formato || 'texto'})`;
  if (p.tipo === 'webhook') return `Webhook ${p.metodo || 'POST'} ${p.url || '…'}`;
  if (p.tipo === 'humano') return 'Deriva a una persona';
  if (p.tipo === 'pedido') return 'Deriva a ventas (pedido)';
  return (p.icono ? `${p.icono} ` : '') + (p.texto || '…');
}

// validarDefLocal devuelve la lista de problemas (vacía = válida).
export function validarDefLocal(def) {
  const fallos = [];
  if (!def || typeof def !== 'object') return ['Definición vacía.'];
  if (!def.inicio || !String(def.inicio).trim()) fallos.push('Falta el paso inicial.');
  if (!Array.isArray(def.pasos) || !def.pasos.length) { fallos.push('Sin pasos.'); return fallos; }
  const porClave = {};
  for (const p of def.pasos) {
    if (!p || !CLAVE_OK.test(p.clave || '')) { fallos.push(`Clave inválida «${p?.clave ?? ''}» (minúsculas, números, _).`); continue; }
    if (porClave[p.clave]) fallos.push(`Clave duplicada «${p.clave}».`);
    porClave[p.clave] = p;
  }
  if (def.inicio && !porClave[def.inicio]) fallos.push(`El inicio «${def.inicio}» no existe.`);
  const irA = (clave, donde) => {
    if (!clave) return;
    if (!porClave[clave]) fallos.push(`${donde} apunta a paso inexistente «${clave}».`);
  };
  for (const p of Object.values(porClave)) {
    const donde = `Paso ${p.clave}`;
    switch (p.tipo) {
      case 'mensaje':
        if (!String(p.texto || '').trim()) fallos.push(`${donde} sin texto.`);
        if (!cabe(p.texto, 1000)) fallos.push(`${donde} con texto de más de 1000 caracteres.`);
        irA(p.siguiente, donde);
        break;
      case 'botones': {
        if (!String(p.texto || '').trim()) fallos.push(`${donde} sin texto.`);
        if (!cabe(p.texto, 1000)) fallos.push(`${donde} con texto de más de 1000 caracteres.`);
        if (!cabe(p.titulo, 60) || !cabe(p.pie, 60)) fallos.push(`${donde} con título o pie de más de 60 caracteres.`);
        const ops = p.botones || [];
        if (ops.length < 1 || ops.length > 3) fallos.push(`${donde} lleva de 1 a 3 botones.`);
        if (!String(p.respaldo || '').trim()) fallos.push(`${donde} sin respaldo en texto (obligatorio).`);
        for (const o of ops) {
          if (!String(o.id || '').trim() || !String(o.etiqueta || '').trim()) fallos.push(`${donde} tiene botón sin id o etiqueta.`);
          if (!cabe(o.etiqueta, 25)) fallos.push(`Botón «${o.id || '?'}» de ${donde} con etiqueta de más de 25 caracteres.`);
          if (!o.ir_a) fallos.push(`Botón «${o.id || '?'}» de ${donde} sin destino.`);
          irA(o.ir_a, donde);
        }
        break;
      }
      case 'lista': {
        if (!String(p.texto || '').trim()) fallos.push(`${donde} sin texto.`);
        if (!cabe(p.texto, 1000)) fallos.push(`${donde} con texto de más de 1000 caracteres.`);
        if (!cabe(p.titulo, 60) || !cabe(p.pie, 60)) fallos.push(`${donde} con título o pie de más de 60 caracteres.`);
        if (!cabe(p.texto_boton, 25)) fallos.push(`${donde} con texto de botón de más de 25 caracteres.`);
        const secs = p.secciones || [];
        if (!secs.length) fallos.push(`${donde} sin secciones.`);
        if (!String(p.respaldo || '').trim()) fallos.push(`${donde} sin respaldo en texto (obligatorio).`);
        let n = 0;
        for (const s of secs) {
          if (!cabe(s.titulo, 60)) fallos.push(`${donde} con sección de más de 60 caracteres.`);
          for (const f of (s.filas || [])) {
            n++;
            if (!String(f.id || '').trim() || !String(f.titulo || '').trim()) fallos.push(`${donde} tiene fila sin id o título.`);
            if (!cabe(f.titulo, 60)) fallos.push(`Fila «${f.id || '?'}» de ${donde} con título de más de 60 caracteres.`);
            if (!cabe(f.descripcion, 150)) fallos.push(`Fila «${f.id || '?'}» de ${donde} con descripción de más de 150 caracteres.`);
            if (!f.ir_a) fallos.push(`Fila «${f.id || '?'}» de ${donde} sin destino.`);
            irA(f.ir_a, donde);
          }
        }
        if (!n) fallos.push(`${donde} sin filas.`);
        if (n > 10) fallos.push(`${donde} con más de 10 filas (tope de la lista).`);
        break;
      }
      case 'encuesta': {
        if (!String(p.texto || '').trim()) fallos.push(`${donde} sin pregunta.`);
        if (!cabe(p.texto, 255)) fallos.push(`${donde} con pregunta de más de 255 caracteres.`);
        const ops = p.opciones || [];
        if (ops.length < ENCUESTA_MIN_OPCIONES || ops.length > ENCUESTA_MAX_OPCIONES) {
          fallos.push(`${donde} lleva de ${ENCUESTA_MIN_OPCIONES} a ${ENCUESTA_MAX_OPCIONES} opciones (tope de WhatsApp).`);
        }
        const ids = new Set();
        const textos = new Set();
        for (const o of ops) {
          const id = String(o.id || '').trim();
          const et = String(o.etiqueta || '').trim();
          if (!id || !et) { fallos.push(`${donde} tiene opción sin id o texto.`); continue; }
          if (ids.has(id)) fallos.push(`${donde} repite el id de opción «${id}».`);
          ids.add(id);
          if (textos.has(normal(et))) fallos.push(`${donde} repite la opción «${et}».`);
          textos.add(normal(et));
          if (!cabe(et, 100)) fallos.push(`Opción «${id}» de ${donde} con más de 100 caracteres.`);
          if (et.includes('{{')) fallos.push(`Opción «${id}» de ${donde} no admite {{variables}}.`);
          if (!o.ir_a) fallos.push(`Opción «${id}» de ${donde} sin destino.`);
          irA(o.ir_a, donde);
        }
        break;
      }
      case 'espera':
        if (!CLAVE_OK.test(p.variable || '')) fallos.push(`${donde} sin variable válida donde guardar.`);
        if (!['texto', 'numero', 'fecha', 'si_no'].includes(p.validacion || 'texto')) fallos.push(`${donde} con validación desconocida.`);
        irA(p.siguiente, donde);
        break;
      case 'condicion': {
        const reglas = p.reglas || [];
        if (!reglas.length) fallos.push(`${donde} sin reglas.`);
        for (const r of reglas) {
          if (!String(r.variable || '').trim() || !r.ir_a) fallos.push(`${donde} tiene regla incompleta.`);
          irA(r.ir_a, donde);
        }
        irA(p.defecto, donde);
        break;
      }
      case 'ia_gemini':
        if (!String(p.prompt || '').trim()) fallos.push(`${donde} sin pregunta para la IA.`);
        if (p.variable_salida && !CLAVE_OK.test(p.variable_salida)) fallos.push(`${donde} con variable de salida inválida.`);
        if (p.max_tokens && (p.max_tokens < 32 || p.max_tokens > 4000)) fallos.push(`${donde} con max_tokens fuera de 32-4000.`);
        irA(p.siguiente, donde);
        break;
      case 'correo':
        if (!String(p.para || '').trim()) fallos.push(`${donde} sin destinatario.`);
        else if (!String(p.para).includes('@') && !String(p.para).includes('{{')) fallos.push(`${donde} con destinatario inválido.`);
        if (!String(p.asunto || '').trim() || !String(p.cuerpo || '').trim()) fallos.push(`${donde} sin asunto o cuerpo.`);
        irA(p.siguiente, donde);
        break;
      case 'reporte':
        if (!REPORTES_CONOCIDOS.includes(p.reporte_id)) fallos.push(`${donde} con reporte desconocido «${p.reporte_id || ''}».`);
        if (p.formato && !['texto', 'csv', 'pdf'].includes(p.formato)) fallos.push(`${donde} con formato desconocido.`);
        irA(p.siguiente, donde);
        break;
      case 'webhook': {
        const url = String(p.url || '').trim().toLowerCase();
        if (!url.startsWith('http://') && !url.startsWith('https://')) fallos.push(`${donde} sin URL http(s).`);
        if (p.metodo && !['GET', 'POST'].includes(String(p.metodo).toUpperCase())) fallos.push(`${donde} con método distinto de GET/POST.`);
        if (p.timeout_segs && (p.timeout_segs < 2 || p.timeout_segs > 30)) fallos.push(`${donde} con timeout fuera de 2-30 s.`);
        irA(p.siguiente, donde);
        break;
      }
      case 'humano':
      case 'pedido':
        break;
      case 'menu':
      case 'consulta':
        validarPasoMenu(p, donde, fallos, irA);
        break;
      default:
        fallos.push(`${donde} con tipo desconocido «${p.tipo}».`);
    }
  }
  return fallos;
}

// Rejilla del lienzo: el nodo mide hasta 240 de ancho y ~100 de alto (ver
// .wfl-nodo). El flujo baja de arriba abajo porque las asas son Top/Bottom.
export const NODO_ANCHO = 270;
export const NODO_ALTO = 150;

// layoutFlujo: posición determinista para cada paso, por niveles desde el
// inicio (nivel = fila, hermanos en columnas centradas). Los pasos a los que
// no se llega desde el inicio van debajo, como otro árbol, sin pisarse. El
// motor no guarda posiciones (su struct Definicion las descartaría), así que
// al cargar un flujo el dibujo sale siempre de aquí.
export function layoutFlujo(def) {
  const pasos = Array.isArray(def?.pasos) ? def.pasos : [];
  const porClave = new Map(pasos.map(p => [p.clave, p]));
  const nivel = {};
  let base = 0;
  const recorrer = (raiz) => {
    const cola = [[raiz, base]];
    let hondo = base;
    while (cola.length) {
      const [clave, d] = cola.shift();
      if (nivel[clave] !== undefined || !porClave.has(clave)) continue;
      nivel[clave] = d;
      hondo = Math.max(hondo, d);
      for (const sig of destinosDe(porClave.get(clave))) if (nivel[sig] === undefined) cola.push([sig, d + 1]);
    }
    base = hondo + 1;
  };
  if (def?.inicio && porClave.has(def.inicio)) recorrer(def.inicio);
  for (const p of pasos) if (nivel[p.clave] === undefined) recorrer(p.clave);

  const filas = {};
  for (const p of pasos) (filas[nivel[p.clave]] ||= []).push(p.clave);
  const pos = {};
  for (const [d, claves] of Object.entries(filas)) {
    claves.forEach((c, i) => { pos[c] = { x: Math.round((i - (claves.length - 1) / 2) * NODO_ANCHO), y: Number(d) * NODO_ALTO }; });
  }
  return pos;
}

const choca = (a, b) => Math.abs(a.x - b.x) < NODO_ANCHO - 20 && Math.abs(a.y - b.y) < NODO_ALTO - 30;

// huecoLibre: desde la posición deseada, corre a la derecha hasta no pisar a nadie.
function huecoLibre(deseada, ocupadas) {
  const p = { ...deseada };
  while (ocupadas.some(o => choca(p, o))) p.x += NODO_ANCHO;
  return p;
}

// defAGrafo: pasos → nodos + aristas derivadas. Sin posiciones previas se usa
// layoutFlujo; con posiciones (lo que el usuario ya ve o arrastró), cada paso
// nuevo cae debajo del paso que apunta a él —o debajo del todo si nadie lo
// apunta— y nunca encima de otro nodo.
export function defAGrafo(def, posiciones) {
  const pasos = Array.isArray(def?.pasos) ? def.pasos : [];
  const previas = posiciones && Object.keys(posiciones).length ? posiciones : null;
  const pos = {};
  if (!previas) Object.assign(pos, layoutFlujo(def));
  else {
    for (const p of pasos) if (previas[p.clave]) pos[p.clave] = previas[p.clave];
    for (const p of pasos) {
      if (pos[p.clave]) continue;
      const ocupadas = Object.values(pos);
      const padre = pasos.find(q => q.clave !== p.clave && pos[q.clave] && destinosDe(q).includes(p.clave));
      let deseada;
      if (padre) deseada = { x: pos[padre.clave].x, y: pos[padre.clave].y + NODO_ALTO };
      else if (ocupadas.length) deseada = { x: Math.min(...ocupadas.map(o => o.x)), y: Math.max(...ocupadas.map(o => o.y)) + NODO_ALTO };
      else deseada = { x: 0, y: 0 };
      pos[p.clave] = huecoLibre(deseada, ocupadas);
    }
  }
  const nodes = pasos.map(p => ({
    id: p.clave, type: 'paso', position: pos[p.clave], data: { paso: p, inicial: p.clave === def?.inicio }, draggable: true,
  }));
  const claves = new Set(pasos.map(p => p.clave));
  const edges = [];
  const sumar = (p, salida, destino, label) => { if (destino && claves.has(destino)) edges.push(arista(p.clave, destino, label, salida)); };
  for (const p of pasos) {
    sumar(p, 'sig', p.siguiente, 'sigue');
    (p.botones || []).forEach((o, i) => sumar(p, `b${i}`, o.ir_a, o.etiqueta || o.id));
    (p.opciones || []).forEach((o, i) => sumar(p, `o${i}`, o.ir_a, o.etiqueta || o.id));
    (p.secciones || []).forEach((s, si) => (s.filas || []).forEach((f, fi) => sumar(p, `f${si}.${fi}`, f.ir_a, f.titulo || f.id)));
    (p.reglas || []).forEach((r, i) => sumar(p, `r${i}`, r.ir_a, `${r.variable} = ${r.es}`));
    sumar(p, 'def', p.defecto, 'si no');
  }
  return { nodes, edges: etiquetasAgrupadas(edges) };
}

// etiquetasAgrupadas: varias salidas de un paso al MISMO destino (en una
// encuesta, «Excelente» y «Bien» → gracias) se dibujan como una flecha por
// opción, pero sus rótulos caían en el mismo punto del camino y se pisaban
// («Ex Bien te»). El primero lleva todos los rótulos juntos y los demás van
// sin rótulo: las flechas siguen siendo una por salida.
function etiquetasAgrupadas(edges) {
  const grupos = new Map();
  for (const e of edges) {
    const k = `${e.source}->${e.target}`;
    if (!grupos.has(k)) grupos.set(k, []);
    grupos.get(k).push(e);
  }
  return edges.map((e) => {
    const g = grupos.get(`${e.source}->${e.target}`);
    if (g.length < 2) return e;
    return g[0] === e ? { ...e, label: g.map(x => x.label).filter(Boolean).join(' · ') } : { ...e, label: '' };
  });
}

// conectarSalida: pone `destino` en la primera salida LIBRE de `paso` (nunca
// pisa un destino ya elegido). Devuelve el paso nuevo, o null si no queda
// salida libre. Con crearOpcion, a botones/lista les añade una opción más
// (hasta el tope de WhatsApp) en vez de rendirse.
export function conectarSalida(paso, destino, { crearOpcion = false } = {}) {
  if (!paso || !destino || paso.clave === destino) return null;
  switch (paso.tipo) {
    case 'humano':
    case 'pedido':
      return null;
    case 'botones': {
      const ops = paso.botones || [];
      const i = ops.findIndex(o => !o.ir_a);
      if (i >= 0) return { ...paso, botones: ops.map((o, j) => (j === i ? { ...o, ir_a: destino } : o)) };
      if (!crearOpcion || ops.length >= 3) return null;
      return { ...paso, botones: [...ops, { id: `op${ops.length + 1}`, etiqueta: `Opción ${ops.length + 1}`, ir_a: destino }] };
    }
    case 'lista': {
      const secs = paso.secciones || [];
      for (let si = 0; si < secs.length; si++) {
        const fi = (secs[si].filas || []).findIndex(f => !f.ir_a);
        if (fi >= 0) {
          return { ...paso, secciones: secs.map((s, j) => (j !== si ? s : { ...s, filas: s.filas.map((f, k) => (k === fi ? { ...f, ir_a: destino } : f)) })) };
        }
      }
      const total = secs.reduce((a, s) => a + (s.filas || []).length, 0);
      if (!crearOpcion || total >= 10) return null;
      const ult = secs.length ? secs.length - 1 : 0;
      const base = secs.length ? secs : [{ titulo: '', filas: [] }];
      return { ...paso, secciones: base.map((s, j) => (j !== ult ? s : { ...s, filas: [...(s.filas || []), { id: `fila${total + 1}`, titulo: `Opción ${total + 1}`, descripcion: '', ir_a: destino }] })) };
    }
    case 'encuesta': {
      const ops = paso.opciones || [];
      const i = ops.findIndex(o => !o.ir_a);
      if (i >= 0) return { ...paso, opciones: ops.map((o, j) => (j === i ? { ...o, ir_a: destino } : o)) };
      if (!crearOpcion || ops.length >= ENCUESTA_MAX_OPCIONES) return null;
      return { ...paso, opciones: [...ops, { id: idOpcionLibre(ops), etiqueta: `Opción ${ops.length + 1}`, ir_a: destino }] };
    }
    case 'menu':
    case 'consulta':
      return conectarMenu(paso, destino, { crearOpcion });
    case 'condicion': {
      const reglas = paso.reglas || [];
      const i = reglas.findIndex(r => !r.ir_a);
      if (i >= 0) return { ...paso, reglas: reglas.map((r, j) => (j === i ? { ...r, ir_a: destino } : r)) };
      return paso.defecto ? null : { ...paso, defecto: destino };
    }
    default:
      return paso.siguiente ? null : { ...paso, siguiente: destino };
  }
}

// fallosDelPaso: los fallos de validarDefLocal que hablan de ESTE paso
// («Paso x …», «Botón «o» de Paso x …»). Por palabra entera: «paso_1» no se
// lleva los fallos de «paso_10».
export function fallosDelPaso(errores, clave) {
  const esc = String(clave).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`(^|\\s)Paso ${esc}(?![a-z0-9_])|«${esc}»`);
  return errores.filter(e => re.test(e));
}

// idOpcionLibre: `opN` que no choque con los ids que ya hay (al borrar una
// opción del medio, `op${n+1}` repetiría el de otra).
export function idOpcionLibre(ops) {
  let n = (ops || []).length + 1;
  while ((ops || []).some(o => o.id === `op${n}`)) n++;
  return `op${n}`;
}

function destinosDe(p) {
  const out = [];
  if (p.siguiente) out.push(p.siguiente);
  for (const o of (p.botones || [])) if (o.ir_a) out.push(o.ir_a);
  for (const o of (p.opciones || [])) if (o.ir_a) out.push(o.ir_a);
  for (const s of (p.secciones || [])) for (const f of (s.filas || [])) if (f.ir_a) out.push(f.ir_a);
  for (const r of (p.reglas || [])) if (r.ir_a) out.push(r.ir_a);
  if (p.defecto) out.push(p.defecto);
  return out;
}

// El id sale de la SALIDA (botón i, fila i, regla i…), no de la etiqueta: dos
// botones con el mismo texto y destino daban el mismo id y React Flow pintaba
// una sola flecha. markerEnd 'arrowclosed' = MarkerType.ArrowClosed (este
// módulo no importa la librería para seguir siendo lógica pura).
function arista(from, to, label, salida) {
  return {
    id: `${from}:${salida}`, source: from, target: to, label, type: 'smoothstep', animated: false,
    markerEnd: { type: 'arrowclosed', width: 18, height: 18 },
  };
}

// limpiarReferencias quita destinos hacia claves que ya no existen (al borrar).
export function limpiarReferencias(pasos, validas) {
  const ok = (c) => !c || validas.has(c);
  return pasos.map(p => {
    const q = { ...p };
    if (!ok(q.siguiente)) q.siguiente = '';
    if (Array.isArray(q.botones)) q.botones = q.botones.map(o => (ok(o.ir_a) ? o : { ...o, ir_a: '' }));
    if (Array.isArray(q.opciones)) q.opciones = q.opciones.map(o => (ok(o.ir_a) ? o : { ...o, ir_a: '' }));
    if (Array.isArray(q.secciones)) q.secciones = q.secciones.map(s => ({ ...s, filas: (s.filas || []).map(f => (ok(f.ir_a) ? f : { ...f, ir_a: '' })) }));
    if (Array.isArray(q.reglas)) q.reglas = q.reglas.map(r => (ok(r.ir_a) ? r : { ...r, ir_a: '' }));
    if (!ok(q.defecto)) q.defecto = '';
    return q;
  });
}
