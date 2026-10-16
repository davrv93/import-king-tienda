import { describe, it, expect } from 'vitest';
import {
  pasoVacio, resumenPaso, validarDefLocal, defAGrafo, limpiarReferencias,
  layoutFlujo, conectarSalida, fallosDelPaso, NODO_ANCHO, NODO_ALTO,
  TIPOS_PASO, idOpcionLibre,
} from '../views/flujos/flujoEsquema.js';

const encuesta = () => ({
  inicio: 'hola',
  pasos: [
    { clave: 'hola', tipo: 'mensaje', icono: '🏪', texto: '¿En qué te ayudo?', siguiente: 'pregunta' },
    {
      clave: 'pregunta', tipo: 'botones', texto: 'Elige:', respaldo: 'Responde stock u horario',
      botones: [
        { id: 'stock', etiqueta: 'Ver stock', ir_a: 'fin_stock' },
        { id: 'horario', etiqueta: 'Horario', ir_a: 'fin_horario' },
      ],
    },
    { clave: 'fin_stock', tipo: 'mensaje', texto: 'Dime el producto.' },
    { clave: 'fin_horario', tipo: 'mensaje', texto: 'De 8 a 22.' },
  ],
});

describe('validarDefLocal espeja al motor', () => {
  it('acepta la encuesta de ejemplo', () => {
    expect(validarDefLocal(encuesta())).toEqual([]);
  });

  it('rechaza botones sin respaldo y destinos inexistentes', () => {
    const def = encuesta();
    def.pasos[1].respaldo = '';
    def.pasos[1].botones[0].ir_a = 'noexiste';
    const fallos = validarDefLocal(def);
    expect(fallos.some(f => f.includes('respaldo'))).toBe(true);
    expect(fallos.some(f => f.includes('noexiste'))).toBe(true);
  });

  it('acepta los 6 tipos de negocio con buena config', () => {
    const def = encuesta();
    def.pasos.push(
      { clave: 'ia', tipo: 'ia_gemini', prompt: 'Resume', variable_salida: 'r', siguiente: 'co' },
      { clave: 'co', tipo: 'correo', para: '{{email}}', asunto: 'A', cuerpo: 'C', siguiente: 're' },
      { clave: 're', tipo: 'reporte', reporte_id: 'ventas_hoy', formato: 'texto', siguiente: 'wh' },
      { clave: 'wh', tipo: 'webhook', url: 'https://n8n.local/hook', siguiente: 'hu' },
      { clave: 'hu', tipo: 'humano' },
    );
    def.pasos.find(p => p.clave === 'fin_horario').siguiente = 'ia';
    expect(validarDefLocal(def)).toEqual([]);
  });

  it('rechaza negocio mal configurado', () => {
    const mal = (p) => validarDefLocal({ inicio: 'x', pasos: [p] });
    expect(mal({ clave: 'x', tipo: 'ia_gemini' }).length).toBeGreaterThan(0);
    expect(mal({ clave: 'x', tipo: 'correo', para: 'sin-arroba', asunto: 'A', cuerpo: 'C' }).length).toBeGreaterThan(0);
    expect(mal({ clave: 'x', tipo: 'reporte', reporte_id: 'inventado' }).length).toBeGreaterThan(0);
    expect(mal({ clave: 'x', tipo: 'webhook', url: 'ftp://x' }).length).toBeGreaterThan(0);
  });

  it('rechaza espera sin variable y condición sin reglas', () => {
    expect(validarDefLocal({ inicio: 'a', pasos: [{ clave: 'a', tipo: 'espera', texto: 'x' }] }).length).toBeGreaterThan(0);
    expect(validarDefLocal({ inicio: 'a', pasos: [{ clave: 'a', tipo: 'condicion', reglas: [] }] }).length).toBeGreaterThan(0);
  });
});

describe('defAGrafo deriva nodos y flechas', () => {
  it('un nodo por paso y flechas por destino', () => {
    const { nodes, edges } = defAGrafo(encuesta(), {});
    expect(nodes.map(n => n.id).sort()).toEqual(['fin_horario', 'fin_stock', 'hola', 'pregunta']);
    // hola→pregunta, 2 botones, sin salida en los finales = 3 flechas
    expect(edges).toHaveLength(3);
    expect(nodes.find(n => n.id === 'hola').data.inicial).toBe(true);
  });

  it('respeta posiciones ya arrastradas', () => {
    const { nodes } = defAGrafo(encuesta(), { hola: { x: 5, y: 7 } });
    expect(nodes.find(n => n.id === 'hola').position).toEqual({ x: 5, y: 7 });
  });
});

describe('el lienzo no apila pasos ni pierde flechas', () => {
  const claveDe = (p) => `${p.x},${p.y}`;

  it('layoutFlujo: posiciones únicas, por niveles desde el inicio, huérfanos debajo', () => {
    const def = encuesta();
    def.pasos.push({ clave: 'suelto', tipo: 'mensaje', texto: 'nadie llega' });
    const pos = layoutFlujo(def);
    const vistos = new Set(Object.values(pos).map(claveDe));
    expect(vistos.size).toBe(def.pasos.length);
    expect(pos.hola.y).toBe(0);
    expect(pos.pregunta.y).toBe(NODO_ALTO);
    expect(pos.fin_stock.y).toBe(2 * NODO_ALTO);
    expect(pos.fin_horario.y).toBe(2 * NODO_ALTO);
    expect(pos.suelto.y).toBeGreaterThan(pos.fin_stock.y);
  });

  it('un paso nuevo no cae encima de otro (el bug: todos en 0,0)', () => {
    // Así llegaba antes: el primero ya tiene posición en el lienzo y el nuevo no.
    const def = { inicio: 'bienvenida', pasos: [pasoVacio('mensaje', 'bienvenida'), pasoVacio('botones', 'paso_2')] };
    const { nodes } = defAGrafo(def, { bienvenida: { x: 0, y: 0 } });
    const [a, b] = nodes.map(n => n.position);
    expect(claveDe(a)).not.toBe(claveDe(b));
    // Tres más, cada uno sin posición previa y colgando del anterior.
    let pasos = def.pasos;
    let pos = Object.fromEntries(nodes.map(n => [n.id, n.position]));
    for (const clave of ['paso_3', 'paso_4', 'paso_5']) {
      const ancla = pasos[pasos.length - 1];
      pasos = [...pasos.map(p => (p === ancla ? (conectarSalida(p, clave) || p) : p)), pasoVacio('mensaje', clave)];
      const g = defAGrafo({ inicio: 'bienvenida', pasos }, pos);
      pos = Object.fromEntries(g.nodes.map(n => [n.id, n.position]));
    }
    expect(new Set(Object.values(pos).map(claveDe)).size).toBe(5);
    expect(pos.paso_4.y).toBe(pos.paso_3.y + NODO_ALTO);
  });

  it('el hijo va debajo del padre y, si ese hueco está ocupado, a la derecha', () => {
    const def = {
      inicio: 'a',
      pasos: [
        { clave: 'a', tipo: 'botones', botones: [{ id: 'x', etiqueta: 'X', ir_a: 'b' }, { id: 'y', etiqueta: 'Y', ir_a: 'c' }] },
        { clave: 'b', tipo: 'mensaje' },
        { clave: 'c', tipo: 'mensaje' },
      ],
    };
    const { nodes } = defAGrafo(def, { a: { x: 0, y: 0 }, b: { x: 0, y: NODO_ALTO } });
    expect(nodes.find(n => n.id === 'c').position).toEqual({ x: NODO_ANCHO, y: NODO_ALTO });
  });

  it('flechas con punta, ids únicos aunque dos botones repitan texto y destino', () => {
    const def = {
      inicio: 'a',
      pasos: [
        { clave: 'a', tipo: 'botones', botones: [{ id: 'x', etiqueta: 'Sí', ir_a: 'b' }, { id: 'y', etiqueta: 'Sí', ir_a: 'b' }] },
        { clave: 'b', tipo: 'mensaje', siguiente: 'noexiste' },
      ],
    };
    const { edges } = defAGrafo(def);
    expect(edges.map(e => e.id)).toEqual(['a:b0', 'a:b1']); // la que apunta a un paso inexistente no se dibuja
    expect(edges.every(e => e.markerEnd?.type === 'arrowclosed')).toBe(true);
  });
});

describe('conectarSalida llena la primera salida libre y nunca pisa', () => {
  it('mensaje: siguiente vacío → se conecta; ocupado → null', () => {
    const p = pasoVacio('mensaje', 'a');
    const c = conectarSalida(p, 'b');
    expect(c.siguiente).toBe('b');
    expect(conectarSalida(c, 'z')).toBeNull();
    expect(conectarSalida(p, 'a')).toBeNull(); // a sí mismo, no
  });

  it('botones: primer botón sin destino; lleno → crea opción solo si se pide y hasta 3', () => {
    let p = pasoVacio('botones', 'a');
    p = conectarSalida(p, 'b');
    expect(p.botones[0].ir_a).toBe('b');
    expect(conectarSalida(p, 'c')).toBeNull();
    p = conectarSalida(p, 'c', { crearOpcion: true });
    p = conectarSalida(p, 'd', { crearOpcion: true });
    expect(p.botones.map(o => o.ir_a)).toEqual(['b', 'c', 'd']);
    expect(conectarSalida(p, 'e', { crearOpcion: true })).toBeNull();
  });

  it('lista, condición, humano', () => {
    expect(conectarSalida(pasoVacio('lista', 'a'), 'b').secciones[0].filas[0].ir_a).toBe('b');
    const cond = conectarSalida(pasoVacio('condicion', 'a'), 'b');
    expect(cond.reglas[0].ir_a).toBe('b');
    expect(conectarSalida(cond, 'c').defecto).toBe('c');
    expect(conectarSalida(pasoVacio('humano', 'a'), 'b')).toBeNull();
  });
});

describe('fallosDelPaso', () => {
  it('reparte por palabra entera: paso_1 no se lleva los de paso_10', () => {
    const errores = ['Paso paso_1 sin texto.', 'Botón «op1» de Paso paso_10 sin destino.', 'Clave duplicada «paso_1».'];
    expect(fallosDelPaso(errores, 'paso_1')).toEqual(['Paso paso_1 sin texto.', 'Clave duplicada «paso_1».']);
    expect(fallosDelPaso(errores, 'paso_10')).toEqual(['Botón «op1» de Paso paso_10 sin destino.']);
  });
});

describe('limpiarReferencias corta destinos borrados', () => {
  it('vacía siguiente/ir_a/defecto hacia claves ausentes', () => {
    const pasos = [
      { clave: 'a', tipo: 'mensaje', texto: 'x', siguiente: 'b' },
      { clave: 'c', tipo: 'botones', texto: 'y', respaldo: 'r', botones: [{ id: 'o', etiqueta: 'O', ir_a: 'b' }] },
    ];
    const limpios = limpiarReferencias(pasos, new Set(['a', 'c']));
    expect(limpios[0].siguiente).toBe('');
    expect(limpios[1].botones[0].ir_a).toBe('');
  });
});

describe('pasoVacio y resumenPaso', () => {
  it('cada tipo trae su forma mínima', () => {
    for (const tipo of ['mensaje', 'botones', 'lista', 'espera', 'condicion', 'ia_gemini', 'correo', 'reporte', 'webhook', 'humano', 'pedido']) {
      const p = pasoVacio(tipo, 'x');
      expect(p.tipo).toBe(tipo);
      expect(p.clave).toBe('x');
      expect(resumenPaso(p)).toBeTruthy();
    }
  });
});

// ── Paso encuesta (poll nativo de WhatsApp) ─────────────────────────────────
const conEncuesta = (opciones) => ({
  inicio: 'e',
  pasos: [
    { clave: 'e', tipo: 'encuesta', texto: '¿Cómo te atendimos, {{nombre}}?', opciones },
    { clave: 'bien', tipo: 'mensaje', texto: '¡Gracias!' },
    { clave: 'mal', tipo: 'mensaje', texto: 'Lo sentimos.' },
  ],
});
const op = (i, ir_a = 'bien') => ({ id: `op${i}`, etiqueta: `Opción ${i}`, ir_a });

describe('paso encuesta', () => {
  it('está en la barra Añadir y nace con dos opciones sin destino', () => {
    expect(TIPOS_PASO.encuesta.label).toBe('Encuesta');
    const p = pasoVacio('encuesta', 'e1');
    expect(p.opciones).toHaveLength(2);
    expect(p.opciones.every(o => o.ir_a === '')).toBe(true);
  });

  it('acepta de 2 a 12 opciones y rechaza 1 y 13 (tope de WhatsApp)', () => {
    const n = (k) => Array.from({ length: k }, (_, i) => op(i + 1));
    expect(validarDefLocal(conEncuesta(n(2)))).toEqual([]);
    expect(validarDefLocal(conEncuesta(n(12)))).toEqual([]);
    expect(validarDefLocal(conEncuesta(n(1))).some(f => f.includes('de 2 a 12'))).toBe(true);
    expect(validarDefLocal(conEncuesta(n(13))).some(f => f.includes('de 2 a 12'))).toBe(true);
  });

  it('rechaza texto repetido, variables en opciones y opciones sin destino', () => {
    const f = validarDefLocal(conEncuesta([
      op(1), { id: 'op2', etiqueta: ' opción 1 ', ir_a: 'mal' }, { id: 'op3', etiqueta: '{{x}}', ir_a: 'mal' }, { id: 'op4', etiqueta: 'Sin destino', ir_a: '' },
    ]));
    expect(f.some(x => x.includes('repite la opción'))).toBe(true);
    expect(f.some(x => x.includes('no admite {{variables}}'))).toBe(true);
    expect(f.some(x => x.includes('«op4»') && x.includes('sin destino'))).toBe(true);
    // Los fallos de una opción se pintan en SU paso del lienzo.
    expect(fallosDelPaso(f, 'e').length).toBe(f.length);
  });

  it('dibuja una flecha por opción, aunque dos vayan al mismo destino', () => {
    const { edges } = defAGrafo(conEncuesta([op(1, 'bien'), op(2, 'mal'), op(3, 'mal')]));
    const deE = edges.filter(e => e.source === 'e');
    expect(deE.map(e => e.id)).toEqual(['e:o0', 'e:o1', 'e:o2']);
    // Mismo destino: un solo rótulo con las dos opciones (no se pisan).
    expect(deE.map(e => e.label)).toEqual(['Opción 1', 'Opción 2 · Opción 3', '']);
  });

  it('conectar llena la primera opción libre y crea una nueva hasta 12', () => {
    const p = { clave: 'e', tipo: 'encuesta', texto: '?', opciones: [op(1, 'bien'), op(2, '')] };
    expect(conectarSalida(p, 'mal').opciones[1].ir_a).toBe('mal');
    const llena = { ...p, opciones: [op(1), op(2)] };
    expect(conectarSalida(llena, 'mal')).toBeNull();
    const mas = conectarSalida(llena, 'mal', { crearOpcion: true });
    expect(mas.opciones).toHaveLength(3);
    expect(mas.opciones[2]).toMatchObject({ id: 'op3', ir_a: 'mal' });
    const doce = { ...p, opciones: Array.from({ length: 12 }, (_, i) => op(i + 1)) };
    expect(conectarSalida(doce, 'mal', { crearOpcion: true })).toBeNull();
  });

  it('idOpcionLibre no repite ids tras borrar una del medio', () => {
    expect(idOpcionLibre([{ id: 'op1' }, { id: 'op3' }])).toBe('op4');
  });

  it('borrar un paso vacía los destinos de las opciones que lo apuntaban', () => {
    const def = conEncuesta([op(1, 'bien'), op(2, 'mal')]);
    const resto = limpiarReferencias(def.pasos.filter(p => p.clave !== 'mal'), new Set(['e', 'bien']));
    expect(resto[0].opciones.map(o => o.ir_a)).toEqual(['bien', '']);
  });

  it('el resumen del nodo enseña la pregunta y las opciones', () => {
    expect(resumenPaso(conEncuesta([op(1), op(2)]).pasos[0])).toBe('¿Cómo te atendimos, {{nombre}}? [Opción 1 | Opción 2]');
  });

  it('el layout pone los destinos de la encuesta debajo', () => {
    const pos = layoutFlujo(conEncuesta([op(1, 'bien'), op(2, 'mal')]));
    expect(pos.bien.y).toBe(NODO_ALTO);
    expect(pos.mal.y).toBe(NODO_ALTO);
    expect(Math.abs(pos.bien.x - pos.mal.x)).toBe(NODO_ANCHO);
  });
});
