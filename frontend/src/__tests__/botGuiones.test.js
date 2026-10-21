// Guiones del bot (BotGuiones.jsx): los ayudantes puros que ordenan y validan los pasos.
import { describe, it, expect } from 'vitest';
import { moverPaso, resumenPasos, faltaDe, MAX_PASOS, MAX_VARIANTES, variantesDe, conVariante, ponVariante, sinVariante, pasoCuerpo } from '../components/BotGuiones.jsx';

const t = (texto) => ({ tipo: 'texto', texto });
const f = (ruta = 'guiones/2/evidencia-a.jpg') => ({ tipo: 'foto', pie: '', imagen: { ruta } });
const v = () => ({ tipo: 'video', pie: '', imagen: { ruta: 'guiones/2/evidencia-b.mp4' } });

describe('moverPaso', () => {
  it('sube y baja un paso sin tocar el arreglo original', () => {
    const p = [t('a'), t('b'), t('c')];
    expect(moverPaso(p, 1, -1).map((x) => x.texto)).toEqual(['b', 'a', 'c']);
    expect(moverPaso(p, 1, 1).map((x) => x.texto)).toEqual(['a', 'c', 'b']);
    expect(p.map((x) => x.texto)).toEqual(['a', 'b', 'c']);
  });
  it('en los bordes no hace nada', () => {
    const p = [t('a'), t('b')];
    expect(moverPaso(p, 0, -1)).toBe(p);
    expect(moverPaso(p, 1, 1)).toBe(p);
  });
});

describe('resumenPasos', () => {
  it('cuenta textos, fotos, videos y tandas de 8 fotos/videos', () => {
    const p = [t('x'), ...Array.from({ length: 7 }, () => f()), v(), v(), t('y')];
    expect(resumenPasos(p)).toEqual({ pasos: 11, textos: 2, fotos: 7, videos: 2, tandas: 2 });
    expect(resumenPasos([t('solo')]).tandas).toBe(1);
  });
});

describe('faltaDe', () => {
  const base = { etiqueta_menu: 'Evidencia 📸', posicion_menu: 6, activo: true, pasos: [t('Hola mi king'), f(), v()] };
  it('un guion completo no tiene faltas', () => { expect(faltaDe(base)).toBe(''); });
  it('etiqueta vacía o de más de 24 caracteres', () => {
    expect(faltaDe({ ...base, etiqueta_menu: ' ' })).toMatch(/etiqueta/);
    expect(faltaDe({ ...base, etiqueta_menu: 'a'.repeat(25) })).toMatch(/24/);
  });
  it('posición fuera de 1–9', () => { expect(faltaDe({ ...base, posicion_menu: 0 })).toMatch(/1 a 9/); });
  it('texto vacío, foto o video sin archivo, y tope de pasos', () => {
    expect(faltaDe({ ...base, pasos: [t('  ')] })).toMatch(/paso 1/);
    expect(faltaDe({ ...base, pasos: [{ tipo: 'foto', pie: 'x', imagen: null }] })).toMatch(/la foto/);
    expect(faltaDe({ ...base, pasos: [{ tipo: 'video', pie: 'x', imagen: null }] })).toMatch(/el video/);
    expect(faltaDe({ ...base, pasos: Array.from({ length: MAX_PASOS + 1 }, () => t('x')) })).toMatch(/máximo/);
  });
  it('activar sin pasos no se puede; apagado sin pasos sí', () => {
    expect(faltaDe({ ...base, pasos: [] })).toMatch(/al menos un paso/);
    expect(faltaDe({ ...base, activo: false, pasos: [] })).toBe('');
  });
});

describe('variaciones de un paso', () => {
  it('el máximo es 3 y agregar no pasa de ahí (sin tocar el original)', () => {
    expect(MAX_VARIANTES).toBe(3);
    const p0 = t('Hola mi king');
    const p1 = conVariante(p0);
    expect(variantesDe(p0)).toEqual([]);
    expect(variantesDe(p1)).toEqual(['']);
    const p3 = conVariante(conVariante(p1));
    expect(variantesDe(p3)).toHaveLength(3);
    expect(conVariante(p3)).toBe(p3);
  });
  it('poner y quitar una variación por posición', () => {
    let p = { ...t('Hola mi king'), variantes: ['a', 'b', 'c'] };
    expect(variantesDe(ponVariante(p, 1, 'B')).join()).toBe('a,B,c');
    expect(variantesDe(sinVariante(p, 0)).join()).toBe('b,c');
    expect(ponVariante(p, 5, 'x')).toBe(p);
    expect(sinVariante(p, -1)).toBe(p);
    expect(p.variantes.join()).toBe('a,b,c');
  });
  it('el cuerpo de un paso lleva las variaciones solo si las hay', () => {
    expect(pasoCuerpo(t('Hola'))).toEqual({ tipo: 'texto', texto: 'Hola' });
    expect(pasoCuerpo({ ...t('Hola'), variantes: [] })).toEqual({ tipo: 'texto', texto: 'Hola' });
    expect(pasoCuerpo({ ...t('Hola'), variantes: ['Buenas'], _id: 4 })).toEqual({ tipo: 'texto', texto: 'Hola', variantes: ['Buenas'] });
    const foto = { ...f(), pie: 'Pie', variantes: ['Otro pie'] };
    expect(pasoCuerpo(foto)).toEqual({ tipo: 'foto', pie: 'Pie', imagen: { ruta: 'guiones/2/evidencia-a.jpg' }, variantes: ['Otro pie'] });
  });
});

describe('faltaDe con variaciones', () => {
  const base = { etiqueta_menu: 'Evidencia 📸', posicion_menu: 6, activo: true };
  it('un paso con 3 variaciones distintas está bien', () => {
    expect(faltaDe({ ...base, pasos: [{ ...t('Claro mi king'), variantes: ['Dale mi king', 'Mira mi king', 'Con gusto mi king'] }] })).toBe('');
  });
  it('más de 3, una vacía, una repetida o una de más de 1000 caracteres', () => {
    expect(faltaDe({ ...base, pasos: [{ ...t('A'), variantes: ['b', 'c', 'd', 'e'] }] })).toMatch(/más de 3/);
    expect(faltaDe({ ...base, pasos: [t('x'), { ...t('Hola'), variantes: ['Buenas', '  '] }] })).toBe('La variación 2 del paso 2 está vacía.');
    expect(faltaDe({ ...base, pasos: [{ ...t('Hola mi king'), variantes: [' HOLA   mi king '] }] })).toMatch(/repite otra redacción/);
    expect(faltaDe({ ...base, pasos: [{ ...t('Hola'), variantes: ['Buenas', ' buenas'] }] })).toMatch(/variación 2 del paso 1 repite/);
    expect(faltaDe({ ...base, pasos: [{ ...t('Hola'), variantes: ['a'.repeat(1001)] }] })).toMatch(/1000 caracteres/);
  });
  it('las variaciones de un pie piden el pie primero', () => {
    expect(faltaDe({ ...base, pasos: [{ ...f(), pie: '', variantes: ['Otro pie'] }] })).toMatch(/Escribe primero el pie del paso 1/);
    expect(faltaDe({ ...base, pasos: [{ ...f(), pie: 'Pie', variantes: ['Otro pie'] }] })).toBe('');
  });
});
