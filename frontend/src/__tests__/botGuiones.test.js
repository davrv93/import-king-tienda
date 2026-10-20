// Guiones del bot (BotGuiones.jsx): los ayudantes puros que ordenan y validan los pasos.
import { describe, it, expect } from 'vitest';
import { moverPaso, resumenPasos, faltaDe, MAX_PASOS } from '../components/BotGuiones.jsx';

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
