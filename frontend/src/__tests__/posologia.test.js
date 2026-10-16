/**
 * Tests unitarios de la ETIQUETA DE POSOLOGÍA (core/posologia.js).
 *
 * La minietiqueta que se pega en la caja del remedio («1 pastilla cada 8 horas
 * por 5 días») la lee un adulto mayor: la frase tiene que salir bien escrita o
 * no salir. Estos tests cubren:
 *   - La frase automática: concordancia de número, media pastilla, momento
 *   - El total de unidades del tratamiento (8 h × 5 d = 15; 24 h × 7 d = 7)
 *   - Datos incompletos ⇒ sin frase inventada (regla «nada inventado»)
 *   - El corte de líneas para el papel térmico
 *   - Los generadores ESC/POS y HTML de la etiqueta
 */
import { describe, it, expect, vi } from 'vitest';

// setup.js mockea escpos.js para los tests de UI (shared.jsx lo arrastra). Aquí
// queremos el módulo DE VERDAD: la etiqueta se valida byte a byte, incluida la
// codificación CP850 de «½» y de los acentos.
vi.unmock('../escpos.js');

import {
  ATAJOS_FRECUENCIA,
  ATAJOS_MOMENTO,
  UNIDADES_POSOLOGIA,
  buildEscPosPosologia,
  buildEtiquetaPosologia,
  buildPosologiaFrase,
  buildPosologiaHTML,
  cantidadConUnidad,
  formatCantidad,
  posologiaTamanos,
  totalTexto,
  totalUnidades,
  unidadDef,
  wrapText,
} from '../core/posologia.js';

/** Decodifica el buffer térmico a texto legible (los bytes < 0x20 se ignoran). */
const decodeEscPos = (buf) =>
  Array.from(buf)
    .map((b) => (b === 0x0a ? '\n' : b >= 0x20 ? String.fromCharCode(b) : ''))
    .join('');

// ══════════════════════════════════════════════════════════════════════════════
// La frase — el caso del enunciado y sus vecinos
// ══════════════════════════════════════════════════════════════════════════════

describe('Frase de posología — se arma sola a partir de cuatro campos', () => {
  it('1 pastilla, cada 8 h, 5 días → «1 pastilla cada 8 horas por 5 días»', () => {
    const r = buildPosologiaFrase({ cantidad: 1, unidad: 'pastilla', cadaHoras: 8, dias: 5 });
    expect(r.ok).toBe(true);
    expect(r.frase).toBe('1 pastilla cada 8 horas por 5 días');
  });

  it('2 cucharadas cada 12 h por 3 días pluraliza la unidad', () => {
    const r = buildPosologiaFrase({ cantidad: 2, unidad: 'cucharada', cadaHoras: 12, dias: 3 });
    expect(r.frase).toBe('2 cucharadas cada 12 horas por 3 días');
  });

  it('un solo día se dice «por 1 día», no «por 1 días»', () => {
    const r = buildPosologiaFrase({ cantidad: 1, unidad: 'sobre', cadaHoras: 24, dias: 1 });
    expect(r.frase).toBe('1 sobre cada 24 horas por 1 día');
  });

  it('cada 1 hora se dice en singular («cada 1 hora»)', () => {
    const r = buildPosologiaFrase({ cantidad: 2, unidad: 'gota', cadaHoras: 1, dias: 1 });
    expect(r.frase).toBe('2 gotas cada 1 hora por 1 día');
  });

  it('el momento va al final, separado por coma', () => {
    const r = buildPosologiaFrase({
      cantidad: 1, unidad: 'capsula', cadaHoras: 24, dias: 7, momento: 'en ayunas',
    });
    expect(r.frase).toBe('1 cápsula cada 24 horas por 7 días, en ayunas');
  });

  it('los cuatro atajos de frecuencia producen frase válida', () => {
    for (const a of ATAJOS_FRECUENCIA) {
      const r = buildPosologiaFrase({ cantidad: 1, unidad: 'pastilla', cadaHoras: a.horas, dias: 5 });
      expect(r.ok).toBe(true);
      expect(r.frase).toContain(`cada ${a.horas} horas`);
    }
  });

  it('los atajos de momento se pegan tal cual al final de la frase', () => {
    for (const m of ATAJOS_MOMENTO) {
      const r = buildPosologiaFrase({ cantidad: 1, unidad: 'pastilla', cadaHoras: 8, dias: 5, momento: m });
      expect(r.frase.endsWith(`, ${m}`)).toBe(true);
    }
  });

  it('acepta números escritos como texto (lo que devuelve un <input>)', () => {
    const r = buildPosologiaFrase({ cantidad: '1', unidad: 'pastilla', cadaHoras: '8', dias: '5' });
    expect(r.frase).toBe('1 pastilla cada 8 horas por 5 días');
  });
});

// ══════════════════════════════════════════════════════════════════════════════
// Media pastilla — la fracción se dice, no se escribe «0.5»
// ══════════════════════════════════════════════════════════════════════════════

describe('Media pastilla', () => {
  it('0.5 pastilla → «media pastilla», no «0.5 pastillas»', () => {
    const r = buildPosologiaFrase({ cantidad: 0.5, unidad: 'pastilla', cadaHoras: 8, dias: 5 });
    expect(r.frase).toBe('media pastilla cada 8 horas por 5 días');
  });

  it('la unidad masculina lleva «medio» («medio sobre»)', () => {
    expect(cantidadConUnidad(0.5, 'sobre')).toBe('medio sobre');
  });

  it('1.5 se escribe con el glifo de fracción y pluraliza («1½ pastillas»)', () => {
    expect(cantidadConUnidad(1.5, 'pastilla')).toBe('1½ pastillas');
  });

  it('las medidas numéricas nunca dicen «media» (5 ml, 0.5 ml)', () => {
    expect(cantidadConUnidad(5, 'ml')).toBe('5 ml');
    expect(cantidadConUnidad(0.5, 'ml')).toBe('½ ml');
  });

  it('formatCantidad usa ½, ¼ y ¾ en vez de decimales', () => {
    expect(formatCantidad(0.5)).toBe('½');
    expect(formatCantidad(0.25)).toBe('¼');
    expect(formatCantidad(2.75)).toBe('2¾');
    expect(formatCantidad(7.5)).toBe('7½');
    expect(formatCantidad(3)).toBe('3');
  });
});

// ══════════════════════════════════════════════════════════════════════════════
// Total de unidades del tratamiento
// ══════════════════════════════════════════════════════════════════════════════

describe('Total de unidades — cuántas se irán en todo el tratamiento', () => {
  it('1 pastilla cada 8 horas por 5 días = 15 pastillas', () => {
    expect(totalUnidades({ cantidad: 1, cadaHoras: 8, dias: 5 })).toBe(15);
  });

  it('1 cápsula cada 24 horas por 7 días = 7', () => {
    expect(totalUnidades({ cantidad: 1, cadaHoras: 24, dias: 7 })).toBe(7);
  });

  it('media pastilla cada 8 horas por 5 días = 7.5 → «7½ pastillas»', () => {
    expect(totalUnidades({ cantidad: 0.5, cadaHoras: 8, dias: 5 })).toBe(7.5);
    expect(totalTexto({ cantidad: 0.5, unidad: 'pastilla', cadaHoras: 8, dias: 5 }))
      .toBe('Total: 7½ pastillas');
  });

  it('2 pastillas cada 12 horas por 3 días = 12', () => {
    expect(totalUnidades({ cantidad: 2, cadaHoras: 12, dias: 3 })).toBe(12);
  });

  it('una sola toma no pluraliza el total («Total: 1 sobre»)', () => {
    expect(totalTexto({ cantidad: 1, unidad: 'sobre', cadaHoras: 24, dias: 1 })).toBe('Total: 1 sobre');
  });

  it('una frecuencia que no reparte el día en tomas exactas NO da total', () => {
    // Cada 5 horas no cabe un número entero de veces en 24 h: un total ahí
    // sería un número inventado. Mejor sin línea de total.
    expect(totalUnidades({ cantidad: 1, cadaHoras: 5, dias: 2 })).toBeNull();
    expect(totalTexto({ cantidad: 1, unidad: 'pastilla', cadaHoras: 5, dias: 2 })).toBe('');
  });

  it('sin datos completos no hay total', () => {
    expect(totalUnidades({ cantidad: 1, cadaHoras: 8 })).toBeNull();
    expect(totalUnidades({})).toBeNull();
  });
});

// ══════════════════════════════════════════════════════════════════════════════
// Nada inventado — datos incompletos no producen frase
// ══════════════════════════════════════════════════════════════════════════════

describe('Datos incompletos — no se inventa media frase', () => {
  it('sin ningún dato: frase vacía y las cuatro cosas que faltan', () => {
    const r = buildPosologiaFrase({});
    expect(r.ok).toBe(false);
    expect(r.frase).toBe('');
    expect(r.faltan).toHaveLength(4);
  });

  it('sin días no se imprime «1 pastilla cada 8 horas» a medias', () => {
    const r = buildPosologiaFrase({ cantidad: 1, unidad: 'pastilla', cadaHoras: 8 });
    expect(r.ok).toBe(false);
    expect(r.frase).toBe('');
    expect(r.faltan).toEqual(['por cuántos días']);
  });

  it('sin unidad tampoco («1 cada 8 horas por 5 días» no significa nada)', () => {
    const r = buildPosologiaFrase({ cantidad: 1, cadaHoras: 8, dias: 5 });
    expect(r.ok).toBe(false);
    expect(r.frase).toBe('');
  });

  it('una unidad que no está en el catálogo no se acepta', () => {
    expect(unidadDef('bidón')).toBeNull();
    expect(buildPosologiaFrase({ cantidad: 1, unidad: 'bidón', cadaHoras: 8, dias: 5 }).ok).toBe(false);
  });

  it('cero y negativos no son cantidades válidas', () => {
    expect(buildPosologiaFrase({ cantidad: 0, unidad: 'pastilla', cadaHoras: 8, dias: 5 }).ok).toBe(false);
    expect(buildPosologiaFrase({ cantidad: 1, unidad: 'pastilla', cadaHoras: 8, dias: -3 }).ok).toBe(false);
  });

  it('texto basura en un campo numérico no pasa', () => {
    expect(buildPosologiaFrase({ cantidad: 'dos', unidad: 'pastilla', cadaHoras: 8, dias: 5 }).ok).toBe(false);
  });
});

// ══════════════════════════════════════════════════════════════════════════════
// La etiqueta completa
// ══════════════════════════════════════════════════════════════════════════════

describe('Etiqueta — medicamento + indicación + total + paciente + botica', () => {
  const base = {
    medicamento: 'Amoxicilina 500 mg',
    cantidad: 1, unidad: 'pastilla', cadaHoras: 8, dias: 5,
    momento: 'después de comer',
    paciente: 'Rosa Quispe Mamani',
    botica: 'Botica San José',
    fecha: '26/08/2026',
  };

  it('arma las cinco piezas de la etiqueta', () => {
    const e = buildEtiquetaPosologia(base);
    expect(e.ok).toBe(true);
    expect(e.medicamento).toBe('Amoxicilina 500 mg');
    expect(e.indicacion).toBe('1 pastilla cada 8 horas por 5 días, después de comer');
    expect(e.total).toBe('Total: 15 pastillas');
    expect(e.paciente).toBe('Rosa Quispe Mamani');
    expect(e.botica).toBe('Botica San José');
  });

  it('sin nombre del medicamento la etiqueta no está lista', () => {
    const e = buildEtiquetaPosologia({ ...base, medicamento: '   ' });
    expect(e.ok).toBe(false);
    expect(e.faltan).toContain('el nombre del medicamento');
  });

  it('sin indicación tampoco, y dice qué campos faltan', () => {
    const e = buildEtiquetaPosologia({ medicamento: 'Ibuprofeno 400 mg' });
    expect(e.ok).toBe(false);
    expect(e.indicacion).toBe('');
    expect(e.faltan.length).toBeGreaterThan(0);
  });

  it('el texto escrito a mano manda sobre la frase automática', () => {
    const e = buildEtiquetaPosologia({ ...base, textoManual: 'Aplicar en la zona 2 veces al día' });
    expect(e.ok).toBe(true);
    expect(e.indicacion).toBe('Aplicar en la zona 2 veces al día');
  });

  it('escrito a mano y SIN campos completos igual imprime (pero sin total)', () => {
    const e = buildEtiquetaPosologia({
      medicamento: 'Crema hidratante',
      textoManual: 'Aplicar en la zona afectada por la mañana',
    });
    expect(e.ok).toBe(true);
    expect(e.total).toBe('');
  });

  it('el paciente y la botica son opcionales: la etiqueta se imprime igual', () => {
    const e = buildEtiquetaPosologia({
      medicamento: 'Paracetamol 500 mg', cantidad: 1, unidad: 'pastilla', cadaHoras: 8, dias: 3,
    });
    expect(e.ok).toBe(true);
    expect(e.paciente).toBe('');
    expect(e.botica).toBe('');
  });
});

// ══════════════════════════════════════════════════════════════════════════════
// Corte de líneas para el papel térmico
// ══════════════════════════════════════════════════════════════════════════════

describe('wrapText — corta sin partir palabras', () => {
  it('reparte la frase en líneas que caben', () => {
    expect(wrapText('1 pastilla cada 8 horas por 5 dias', 14))
      .toEqual(['1 pastilla', 'cada 8 horas', 'por 5 dias']);
  });

  it('el nombre largo del medicamento cabe a doble ancho (21 columnas)', () => {
    const lineas = wrapText('AMOXICILINA 500 MG', 21);
    expect(lineas).toEqual(['AMOXICILINA 500 MG']);
  });

  it('una palabra sola más larga que la línea se parte', () => {
    expect(wrapText('DEXAMETASONAFOSFATO', 10)).toEqual(['DEXAMETASO', 'NAFOSFATO']);
  });

  it('texto vacío no produce líneas', () => {
    expect(wrapText('', 20)).toEqual([]);
    expect(wrapText(null, 20)).toEqual([]);
  });
});

// ══════════════════════════════════════════════════════════════════════════════
// Generadores de salida
// ══════════════════════════════════════════════════════════════════════════════

describe('Salida térmica ESC/POS', () => {
  const etiqueta = buildEtiquetaPosologia({
    medicamento: 'Amoxicilina 500 mg',
    cantidad: 1, unidad: 'pastilla', cadaHoras: 8, dias: 5,
    paciente: 'Rosa Quispe', botica: 'Botica San José', fecha: '26/08/2026',
  });

  it('devuelve bytes y arranca con el INIT de la ticketera (ESC @)', () => {
    const buf = buildEscPosPosologia(etiqueta, { anchoMM: 80 });
    expect(buf).toBeInstanceOf(Uint8Array);
    expect(Array.from(buf.slice(0, 2))).toEqual([0x1b, 0x40]);
  });

  it('lleva el medicamento en mayúsculas, la indicación, el total y el pie', () => {
    const texto = decodeEscPos(buildEscPosPosologia(etiqueta, { anchoMM: 80 }));
    expect(texto).toContain('AMOXICILINA');
    expect(texto).toContain('1 pastilla');
    expect(texto).toContain('por 5');
    expect(texto).toContain('Total: 15 pastillas');
    expect(texto).toContain('Rosa Quispe');
  });

  it('termina con el corte de papel (GS V)', () => {
    const buf = buildEscPosPosologia(etiqueta, { anchoMM: 80 });
    expect(Array.from(buf.slice(-4))).toEqual([0x1d, 0x56, 0x42, 0x00]);
  });

  it('en 58 mm el nombre se reparte en más líneas (menos columnas)', () => {
    const anchas = decodeEscPos(buildEscPosPosologia(etiqueta, { anchoMM: 80 })).split('\n').length;
    const angostas = decodeEscPos(buildEscPosPosologia(etiqueta, { anchoMM: 58 })).split('\n').length;
    expect(angostas).toBeGreaterThan(anchas);
  });

  it('la media pastilla sale con el glifo ½ de CP850 (0xAB), no como «7.5»', () => {
    const media = buildEtiquetaPosologia({
      medicamento: 'Enalapril 10 mg', cantidad: 0.5, unidad: 'pastilla', cadaHoras: 8, dias: 5,
    });
    const buf = buildEscPosPosologia(media, { anchoMM: 80 });
    // El total es 7½ pastillas: el ½ viaja como 0xAB (CP850), no como «.5».
    expect(Array.from(buf)).toContain(0xab);
    expect(decodeEscPos(buf)).toContain('media pastilla');
    expect(decodeEscPos(buf)).not.toContain('7.5');
  });
});

describe('Salida HTML de respaldo', () => {
  const etiqueta = buildEtiquetaPosologia({
    medicamento: 'Amoxicilina 500 mg',
    cantidad: 1, unidad: 'pastilla', cadaHoras: 8, dias: 5,
    paciente: 'Rosa Quispe', botica: 'Botica San José', fecha: '26/08/2026',
  });

  it('es un documento de minietiqueta (50 × 40 mm) con todo el contenido', () => {
    const html = buildPosologiaHTML(etiqueta);
    expect(html).toContain('size: 50mm 40mm');
    expect(html).toContain('AMOXICILINA 500 MG');
    expect(html).toContain('1 pastilla cada 8 horas por 5 días');
    expect(html).toContain('Total: 15 pastillas');
    expect(html).toContain('Rosa Quispe');
    expect(html).toContain('Botica San José · 26/08/2026');
  });

  it('escapa el HTML de los nombres (no se inyecta marcado)', () => {
    const e = buildEtiquetaPosologia({
      medicamento: '<script>x</script>', cantidad: 1, unidad: 'gota', cadaHoras: 8, dias: 2,
    });
    expect(buildPosologiaHTML(e)).not.toContain('<script>X</script>');
    expect(buildPosologiaHTML(e)).toContain('&lt;SCRIPT&gt;');
  });

  it('sin paciente ni botica no deja el pie vacío colgando', () => {
    const e = buildEtiquetaPosologia({
      medicamento: 'Ibuprofeno 400 mg', cantidad: 1, unidad: 'pastilla', cadaHoras: 8, dias: 3,
    });
    expect(buildPosologiaHTML(e)).not.toContain('class="pie"');
  });
});

describe('Tamaño de letra — lo más grande que quepa en 50 × 40 mm', () => {
  const conIndicacion = (texto) => ({ medicamento: 'X', indicacion: texto });

  it('una indicación corta va al cuerpo máximo', () => {
    expect(posologiaTamanos(conIndicacion('1 pastilla cada 8 horas por 5 días')).ind).toBe(4.2);
  });

  it('una indicación larga baja de cuerpo para no salirse de la etiqueta', () => {
    const larga = posologiaTamanos(conIndicacion(
      '1 pastilla cada 8 horas por 5 días, después de comer y con abundante agua',
    )).ind;
    expect(larga).toBeLessThan(4.2);
  });

  it('el nombre corto del medicamento sale al máximo (5.1 mm)', () => {
    expect(posologiaTamanos({ medicamento: 'Ibuprofeno' }).med).toBe(5.1);
  });

  it('un nombre largo se achica, pero nunca por debajo de 3.6 mm', () => {
    const t = posologiaTamanos({ medicamento: 'Dexametasona fosfato sódico 4 mg/ml ampolla' });
    expect(t.med).toBe(3.6);
  });

  it('el HTML impreso lleva el cuerpo calculado, no uno fijo', () => {
    const e = buildEtiquetaPosologia({
      medicamento: 'Ibuprofeno', cantidad: 1, unidad: 'pastilla', cadaHoras: 8, dias: 3,
    });
    expect(buildPosologiaHTML(e)).toContain(`font-size: ${posologiaTamanos(e).med}mm`);
  });
});

describe('Catálogo de unidades', () => {
  it('todas las unidades declaran singular, plural y género', () => {
    for (const u of UNIDADES_POSOLOGIA) {
      expect(u.one).toBeTruthy();
      expect(u.many).toBeTruthy();
      expect(['f', 'm']).toContain(u.gender);
    }
  });

  it('no hay claves repetidas', () => {
    const keys = UNIDADES_POSOLOGIA.map((u) => u.key);
    expect(new Set(keys).size).toBe(keys.length);
  });
});
