import { describe, it, expect } from 'vitest';
import {
  pasoVacio, resumenPaso, validarDefLocal, defAGrafo, conectarSalida, TIPOS_PASO,
} from '../views/flujos/flujoEsquema.js';
import { textoMenuNumerado, CONSULTAS } from '../views/flujos/flujoMenuEsquema.js';

// Lo que genera el conversor del pod para el menú de clientes en texto.
const menuClientes = () => ({
  inicio: 'menu',
  pasos: [
    {
      clave: 'menu', tipo: 'menu', texto: 'Hola 👋 ¿En qué te ayudo?',
      opciones: [
        { id: 'wa2n:1', etiqueta: 'Horario de atención', ir_a: 'n1' },
        { id: 'wa2n:2', etiqueta: 'Consultar stock', ir_a: 'n2' },
      ],
    },
    { clave: 'n1', tipo: 'consulta', accion: 'horario' },
    { clave: 'n2', tipo: 'espera', texto: '¿Qué producto buscas?', variable: 'producto', validacion: 'texto', siguiente: 'n2_r' },
    { clave: 'n2_r', tipo: 'consulta', accion: 'stock', dato: '{{producto}}' },
  ],
});

describe('menús por flujo en el constructor', () => {
  it('conoce los dos tipos nuevos', () => {
    expect(TIPOS_PASO.menu.label).toBe('Menú numerado');
    expect(TIPOS_PASO.consulta.label).toBe('Consulta al sistema');
    expect(pasoVacio('menu', 'm').opciones).toHaveLength(1);
    expect(pasoVacio('consulta', 'c').accion).toBe('horario');
  });

  it('valida el menú convertido y avisa de lo roto', () => {
    expect(validarDefLocal(menuClientes())).toEqual([]);
    const mala = menuClientes();
    mala.pasos[1].accion = 'inventada';
    mala.pasos[0].opciones[1].ir_a = '';
    const fallos = validarDefLocal(mala);
    expect(fallos.some(f => f.includes('consulta desconocida'))).toBe(true);
    expect(fallos.some(f => f.includes('sin destino'))).toBe(true);
  });

  it('un menú numerado admite más de 10 opciones (no es la lista de WhatsApp)', () => {
    const def = menuClientes();
    def.pasos[0].opciones = Array.from({ length: 12 }, (_, i) => ({ id: `o${i}`, etiqueta: `Opción ${i + 1}`, ir_a: 'n1' }));
    expect(validarDefLocal(def)).toEqual([]);
  });

  it('dibuja las flechas de las opciones y del texto libre', () => {
    const def = menuClientes();
    def.pasos[0].defecto = 'n1';
    const { edges } = defAGrafo(def);
    expect(edges.some(e => e.source === 'menu' && e.target === 'n2')).toBe(true);
    expect(edges.some(e => e.source === 'n2' && e.target === 'n2_r')).toBe(true);
  });

  it('conecta salidas libres de menú y consulta', () => {
    const menu = { clave: 'm', tipo: 'menu', opciones: [{ id: 'a', etiqueta: 'A', ir_a: '' }] };
    expect(conectarSalida(menu, 'x').opciones[0].ir_a).toBe('x');
    expect(conectarSalida({ ...menu, opciones: [{ id: 'a', etiqueta: 'A', ir_a: 'y' }] }, 'x', { crearOpcion: true }).opciones).toHaveLength(2);
    expect(conectarSalida({ clave: 'c', tipo: 'consulta', accion: 'horario' }, 'x').siguiente).toBe('x');
  });

  it('resumen y vista del menú como lo verá el cliente', () => {
    const def = menuClientes();
    expect(resumenPaso(def.pasos[0])).toBe('Hola 👋 ¿En qué te ayudo? [2 opciones numeradas]');
    expect(resumenPaso(def.pasos[1])).toBe('Consulta: Horario de atención');
    expect(textoMenuNumerado(def.pasos[0])).toBe('Hola 👋 ¿En qué te ayudo?\n\n*1.* Horario de atención\n*2.* Consultar stock\n\n_Responde con el número de la opción._');
  });

  it('las consultas son las que el pod sabe resolver', () => {
    const ids = CONSULTAS.map(([id]) => id);
    expect(ids).toContain('gerencia:12');
    expect(ids).not.toContain('gerencia:13');
  });
});
