/**
 * Tests del contrato de la marca de motor y de la estadística que decide si el
 * motor Go puede quedarse (core/motorContrato.js).
 *
 * Lo que se protege aquí NO es aritmética por la aritmética: son las tres
 * formas que tiene este panel de mentir, y que ya hemos visto mentir a otros.
 *
 *   1. Contar los NULL como PHP. El contrato lo prohíbe en mayúsculas
 *      (sales.motor: NULL = «no se sabe»). Hacerlo arrastraría todo el
 *      histórico al motor viejo.
 *   2. Enseñar un 0 cuando la respuesta no trae ninguna venta marcada. Un 0
 *      dice «no vendió»; la verdad es «no se sabe quién vendió».
 *   3. Declarar ganador o perdedor con una muestra corta. 39 de 40 y 396 de
 *      400 NO son distinguibles, por mucho que 97,5 % parezca peor que 99 %.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  MARCA,
  CORRECCIONES,
  estadoDeCorreccion,
  veLaComparativaDeMotores,
  motorDeVenta,
  hayMarcaEnRespuesta,
  wilson,
  compararRatios,
  pct,
  pp,
} from '../core/motorContrato.js';

// ══════════════════════════════════════════════════════════════════════════════
// El contrato, tal y como lo fijan la migración y el pod
// ══════════════════════════════════════════════════════════════════════════════

describe('Contrato de sales.motor', () => {
  it('la columna se llama «motor» y los valores son «go» y «php»', () => {
    // Mismo vocabulario que la cabecera X-Pjg-Motor de nginx, a propósito.
    expect(MARCA.columna).toBe('motor');
    expect(MARCA.valores.go).toBe('go');
    expect(MARCA.valores.php).toBe('php');
  });
});

describe('NULL no es PHP', () => {
  it('una venta sin marca es «desconocido», nunca «php»', () => {
    expect(motorDeVenta(null)).toBe('desconocido');
    expect(motorDeVenta(undefined)).toBe('desconocido');
    expect(motorDeVenta('')).toBe('desconocido');
  });

  it('un valor que no está en el contrato tampoco se reparte a ningún motor', () => {
    expect(motorDeVenta('laravel')).toBe('desconocido');
    expect(motorDeVenta('golang')).toBe('desconocido');
  });

  it('reconoce los dos valores buenos sin importar mayúsculas ni espacios', () => {
    expect(motorDeVenta('go')).toBe('go');
    expect(motorDeVenta(' GO ')).toBe('go');
    expect(motorDeVenta('PHP')).toBe('php');
  });
});

// ══════════════════════════════════════════════════════════════════════════════
// El cero falso
// ══════════════════════════════════════════════════════════════════════════════

describe('Sin ventas marcadas no hay cifra que enseñar', () => {
  it('una respuesta con 0 ventas marcadas NO habilita el bloque', () => {
    // Éste es el caso que produce el cero falso: la columna existe, nadie la
    // rellena todavía, y el panel pintaría «Go 0 · PHP 0» como si fuera un dato.
    expect(hayMarcaEnRespuesta({ ventas_marcadas: 0 })).toBe(false);
  });

  it('el backend puede decir que no hay marca aunque mande cifras', () => {
    expect(hayMarcaEnRespuesta({ marca_disponible: false, ventas_marcadas: 120 })).toBe(false);
  });

  it('una respuesta vacía, nula o sin el campo tampoco habilita nada', () => {
    expect(hayMarcaEnRespuesta(null)).toBe(false);
    expect(hayMarcaEnRespuesta({})).toBe(false);
    expect(hayMarcaEnRespuesta({ ventas_marcadas: 'muchas' })).toBe(false);
  });

  it('con al menos una venta marcada sí se habilita', () => {
    expect(hayMarcaEnRespuesta({ ventas_marcadas: 1 })).toBe(true);
  });
});

// ══════════════════════════════════════════════════════════════════════════════
// Wilson: el margen que impide condenar al motor nuevo por azar
// ══════════════════════════════════════════════════════════════════════════════

describe('Intervalo de Wilson', () => {
  it('sin intentos no hay ratio (no es 0 %, es que no hay)', () => {
    expect(wilson(0, 0)).toBeNull();
    expect(wilson(5, null)).toBeNull();
  });

  it('39 de 40 → 97,5 % con un margen ancho, de ~87 % a ~99,6 %', () => {
    const w = wilson(39, 40);
    expect(w.p).toBeCloseTo(0.975, 4);
    expect(w.bajo).toBeCloseTo(0.871, 2);
    expect(w.alto).toBeCloseTo(0.996, 2);
  });

  it('390 de 400 → el mismo 97,5 %, pero con el margen diez veces más estrecho', () => {
    // Mismo ratio, diez veces más muestra. Es exactamente la lección que el
    // panel tiene que transmitir: el ratio solo no dice nada.
    const corto = wilson(39, 40);
    const largo = wilson(390, 400);
    expect(largo.p).toBeCloseTo(corto.p, 6);
    const anchoCorto = corto.alto - corto.bajo;
    const anchoLargo = largo.alto - largo.bajo;
    expect(anchoLargo).toBeLessThan(anchoCorto / 3);
  });

  it('sin ni un fallo el margen NO es cero — 10 de 10 no demuestra perfección', () => {
    // Con la fórmula normal de toda la vida esto daría un intervalo de anchura
    // cero, que es la mentira que Wilson existe para evitar.
    const w = wilson(10, 10);
    expect(w.p).toBe(1);
    expect(w.bajo).toBeLessThan(0.75);
    expect(w.alto).toBe(1);
  });

  it('el intervalo nunca se sale del 0–100 %', () => {
    expect(wilson(0, 5).bajo).toBeGreaterThanOrEqual(0);
    expect(wilson(5, 5).alto).toBeLessThanOrEqual(1);
  });
});

// ══════════════════════════════════════════════════════════════════════════════
// El veredicto
// ══════════════════════════════════════════════════════════════════════════════

describe('Comparar dos motores', () => {
  it('39/40 contra 396/400: parece peor, pero NO es concluyente', () => {
    // 97,5 % contra 99,0 % invita a apagar el interruptor. Con 40 intentos esa
    // diferencia cabe de sobra dentro del azar, y el panel tiene que decirlo.
    const r = compararRatios({ exitos: 39, intentos: 40 }, { exitos: 396, intentos: 400 });
    expect(r.veredicto).toBe('no_concluyente');
  });

  it('por debajo del mínimo de muestra se avisa antes de interpretar nada', () => {
    const r = compararRatios({ exitos: 19, intentos: 20 }, { exitos: 396, intentos: 400 }, 30);
    expect(r.veredicto).toBe('muestra_corta');
  });

  it('con muestra suficiente y márgenes que no se tocan, Go sale peor de verdad', () => {
    const r = compararRatios({ exitos: 900, intentos: 1000 }, { exitos: 990, intentos: 1000 });
    expect(r.veredicto).toBe('go_peor');
    expect(r.diferencia_pp).toBeCloseTo(-9, 1);
  });

  it('la comparación también sabe decir que Go va mejor', () => {
    const r = compararRatios({ exitos: 995, intentos: 1000 }, { exitos: 900, intentos: 1000 });
    expect(r.veredicto).toBe('go_mejor');
  });

  it('si uno de los dos no recibió ni un intento, no hay comparación', () => {
    // El caso de HOY: al motor Go no le llega ni una escritura.
    const r = compararRatios({ exitos: 0, intentos: 0 }, { exitos: 396, intentos: 400 });
    expect(r.veredicto).toBe('sin_datos');
    expect(r.diferencia_pp).toBeNull();
  });
});

// ══════════════════════════════════════════════════════════════════════════════
// Formato
// ══════════════════════════════════════════════════════════════════════════════

describe('Formato de porcentajes y puntos porcentuales', () => {
  it('lo que no es un número se pinta como raya, no como cero', () => {
    expect(pct(null)).toBe('—');
    expect(pct(undefined)).toBe('—');
    expect(pct(NaN)).toBe('—');
    expect(pp(null)).toBe('—');
  });

  it('los puntos porcentuales llevan signo para poder leer la dirección', () => {
    expect(pp(1.25)).toBe('+1.3 pp');
    expect(pp(-1.25)).toBe('-1.3 pp');
  });

  it('el porcentaje se pinta con un decimal', () => {
    expect(pct(0.9831)).toBe('98.3 %');
  });
});

// ══════════════════════════════════════════════════════════════════════════
// Quién ve la comparativa.
//
// Es una puerta, y una puerta que falla ABIERTA no es una puerta. El caso que
// de verdad importa es el cuarto: `startsWith` a secas dejaría entrar a
// «davrv930», que es otra persona.
// ══════════════════════════════════════════════════════════════════════════
describe('veLaComparativaDeMotores', () => {
  it('deja pasar a davrv93 con el email literal de Botica Lima', () => {
    expect(veLaComparativaDeMotores({ email: 'davrv93', role: 'admin' })).toBe(true);
  });

  it('deja pasar también si el email sí es un correo', () => {
    expect(veLaComparativaDeMotores({ email: 'DavRv93@pjg.pe' })).toBe(true);
  });

  it('NO deja pasar a otro admin de la misma botica', () => {
    expect(veLaComparativaDeMotores({ email: 'nathaly', role: 'admin' })).toBe(false);
    expect(veLaComparativaDeMotores({ email: 'pjgsoporte', role: 'admin' })).toBe(false);
  });

  it('NO deja pasar a un nombre que sólo EMPIEZA igual', () => {
    expect(veLaComparativaDeMotores({ email: 'davrv930' })).toBe(false);
    expect(veLaComparativaDeMotores({ email: 'davrv93x@pjg.pe' })).toBe(false);
  });

  it('sin usuario, no se ve: la falta de sesión no puede abrir la puerta', () => {
    expect(veLaComparativaDeMotores(null)).toBe(false);
    expect(veLaComparativaDeMotores(undefined)).toBe(false);
    expect(veLaComparativaDeMotores({})).toBe(false);
    expect(veLaComparativaDeMotores({ email: '', name: '  ' })).toBe(false);
  });
});

// ══════════════════════════════════════════════════════════════════════════
// Correcciones ya desplegadas.
//
// Lo que se protege: que una correccion NO tape lo que ocurrio despues de
// desplegarla. Un arreglo que no arreglo es peor que un fallo conocido, asi
// que ese caso tiene que gritar mas, no menos.
// ══════════════════════════════════════════════════════════════════════════
describe('estadoDeCorreccion', () => {
  const apphub = CORRECCIONES.find((c) => c.id === 'apphub-403-falso');
  const fila = (extra = {}) => ({
    ruta: '/api/apphub/apps/equivalencias/suggest',
    codigo: '403', en_go: 1, en_php: 0, horas: '22', ...extra,
  });

  it('no toca un fallo que nadie ha corregido', () => {
    expect(estadoDeCorreccion({ ruta: '/api/products', codigo: '500', en_php: 0 }, {})).toBe(null);
  });

  it('NO tapa el 403 de una app que de verdad no esta instalada', () => {
    // geomarket-google en Botica Lima: 403 tambien en PHP. Nadie lo arreglo.
    const f = fila({ ruta: '/api/apphub/apps/geomarket-google/crime-pending', en_php: 4 });
    expect(estadoDeCorreccion(f, { fecha: '2026-09-11' })).toBe(null);
  });

  it('mientras no este desplegado, lo dice: arreglado no es corregido', () => {
    expect(apphub.desplegado).toBe(null); // si esto cambia, actualiza la fecha abajo
    expect(estadoDeCorreccion(fila(), { fecha: '2026-09-11' })?.estado).toBe('sin-desplegar');
  });

  describe('con el arreglo ya en produccion', () => {
    const original = apphub.desplegado;
    beforeEach(() => { apphub.desplegado = { fecha: '2026-09-12', hora: 5 }; });
    afterEach(() => { apphub.desplegado = original; });

    it('tacha lo que paso ANTES, el mismo dia', () => {
      expect(estadoDeCorreccion(fila({ horas: '22, 23' }), { fecha: '2026-09-11' })?.estado)
        .toBe('corregido');
      expect(estadoDeCorreccion(fila({ horas: '3, 4' }), { fecha: '2026-09-12' })?.estado)
        .toBe('corregido');
    });

    it('NO tacha lo que paso DESPUES: eso es que el arreglo no arreglo', () => {
      expect(estadoDeCorreccion(fila({ horas: '5' }), { fecha: '2026-09-12' })?.estado)
        .toBe('reaparece');
      expect(estadoDeCorreccion(fila({ horas: '4, 9' }), { fecha: '2026-09-12' })?.estado)
        .toBe('reaparece');
      expect(estadoDeCorreccion(fila({ horas: '1' }), { fecha: '2026-09-13' })?.estado)
        .toBe('reaparece');
    });

    it('sin fecha de franja no afirma que este corregido', () => {
      expect(estadoDeCorreccion(fila(), {})?.estado).toBe('sin-desplegar');
    });
  });
});
