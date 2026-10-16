import { describe, it, expect } from 'vitest';
import { parseHex, luminance, contrast, brandTheme, DEFAULT_ACCENT } from '../core/branding.js';

describe('parseHex', () => {
  it('acepta las tres formas que escribe la gente', () => {
    expect(parseHex('#ffffff')).toEqual({ r: 255, g: 255, b: 255 });
    expect(parseHex('ffffff')).toEqual({ r: 255, g: 255, b: 255 });
    expect(parseHex('#fff')).toEqual({ r: 255, g: 255, b: 255 });
    expect(parseHex('  #067a6f  ')).toEqual({ r: 6, g: 122, b: 111 });
  });

  it('devuelve null en vez de inventar un color', () => {
    expect(parseHex('rojo')).toBeNull();
    expect(parseHex('#12345')).toBeNull();
    expect(parseHex('#gggggg')).toBeNull();
    expect(parseHex('')).toBeNull();
    expect(parseHex(null)).toBeNull();
    expect(parseHex(undefined)).toBeNull();
    expect(parseHex(123456)).toBeNull();
  });
});

describe('luminance', () => {
  it('ancla los extremos', () => {
    expect(luminance(parseHex('#000000'))).toBeCloseTo(0, 5);
    expect(luminance(parseHex('#ffffff'))).toBeCloseTo(1, 5);
  });

  it('pesa el verde por encima del azul, como el ojo', () => {
    expect(luminance(parseHex('#00ff00'))).toBeGreaterThan(luminance(parseHex('#0000ff')));
  });
});

describe('contrast', () => {
  it('blanco contra negro es el máximo de la escala', () => {
    expect(contrast(parseHex('#ffffff'), parseHex('#000000'))).toBeCloseTo(21, 1);
  });

  it('un color contra sí mismo no contrasta', () => {
    expect(contrast(parseHex('#067a6f'), parseHex('#067a6f'))).toBeCloseTo(1, 5);
  });
});

describe('brandTheme', () => {
  it('sobre el verde del sistema el texto va en blanco', () => {
    const t = brandTheme('#067a6f');
    expect(t.onAccent).toBe('#ffffff');
    expect(t.needsEdge).toBe(false);
    expect(t.isDefault).toBe(false);
  });

  // El caso real que motivó todo esto: Botica Lima tiene el color en blanco
  // puro. Con texto blanco la pantalla quedaba ilegible.
  it('sobre blanco puro el texto va oscuro y la cabecera pide una línea', () => {
    const t = brandTheme('#ffffff');
    expect(t.onAccent).toBe('#0f172a');
    expect(t.needsEdge).toBe(true);
    expect(t.accent).toBe('#ffffff');
    expect(contrast(parseHex(t.accent), parseHex(t.onAccent))).toBeGreaterThan(4.5);
  });

  it('sobre negro el texto va claro', () => {
    const t = brandTheme('#000000');
    expect(t.onAccent).toBe('#ffffff');
    expect(t.needsEdge).toBe(false);
  });

  it('el texto elegido SIEMPRE supera el mínimo legible de la norma', () => {
    const colores = ['#ffffff', '#000000', '#067a6f', '#1e3a5f', '#ffff00', '#ff0000',
                     '#7f7f7f', '#808080', '#00ff00', '#123456', '#fefefe', '#0891b2'];
    for (const c of colores) {
      const t = brandTheme(c);
      expect(contrast(parseHex(t.accent), parseHex(t.onAccent))).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('un color inválido cae al del sistema y lo avisa', () => {
    const t = brandTheme('no-es-un-color');
    expect(t.isDefault).toBe(true);
    expect(t.accent).toBe(DEFAULT_ACCENT);
    const vacio = brandTheme('');
    expect(vacio.isDefault).toBe(true);
    expect(vacio.accent).toBe(DEFAULT_ACCENT);
  });

  it('el segundo tono del degradado se distingue del primero', () => {
    for (const c of ['#ffffff', '#000000', '#067a6f', '#1e3a5f']) {
      const t = brandTheme(c);
      expect(t.accentDeep).not.toBe(t.accent);
    }
  });

  // `ink` es el color de marca escribiendo sobre el papel blanco del
  // formulario: el crudo no sirve —un blanco o un amarillo no se leen—.
  it('la tinta de marca se lee sobre el papel blanco, sea cual sea el color', () => {
    const colores = ['#ffffff', '#ffff00', '#00ff00', '#067a6f', '#000000',
                     '#1e3a5f', '#fefefe', '#0891b2', '#ff0000', '#c0c0c0'];
    for (const c of colores) {
      const t = brandTheme(c);
      expect(contrast(parseHex(t.ink), parseHex('#ffffff'))).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('un color ya legible conserva su tono como tinta', () => {
    expect(brandTheme('#067a6f').ink).toBe('#067a6f');
  });

  it('devuelve siempre colores hexadecimales válidos', () => {
    for (const c of ['#ffffff', '#000', '#067a6f', 'basura', null]) {
      const t = brandTheme(c);
      for (const k of ['accent', 'accentDeep', 'onAccent', 'soft', 'ink']) {
        expect(t[k]).toMatch(/^#[0-9a-f]{6}$/);
      }
    }
  });
});
