// @vitest-environment jsdom
/**
 * Tests de la sonda de motor (core/motorSonda.js).
 *
 * Lo que se protege aquí es una sola regla, y es la que da sentido al panel:
 *
 *   UN REBOTE ES UN FALLO DE GO.
 *
 * Cuando el pod no sabe contestar, nginx reenvía la petición al PHP y el cajero
 * recibe su respuesta buena. Si esa petición se contara como acierto de Go —o
 * ni siquiera se contara— el panel diría que el motor nuevo va perfecto
 * mientras el respaldo hace todo el trabajo. Ése es exactamente el error
 * silencioso que este panel existe para impedir.
 *
 * Y la segunda: sin cabecera `X-Pjg-Motor` en NINGUNA respuesta, el interruptor
 * no está aplicado. Eso no es «Go falló todas»: es «a Go no se le pidió nada».
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { leerSonda } from '../core/motorSonda.js';

const CLAVE = 'pjg_motor_sonda_v1';
const FECHA = '2026-09-11';

function sembrar(horas, fallos = {}) {
  localStorage.setItem(CLAVE, JSON.stringify({ horas, fallos }));
}

beforeEach(() => { localStorage.clear(); });

describe('Sin nada medido', () => {
  it('devuelve null, no un objeto de ceros', () => {
    // Un objeto con todo a cero se pintaría como un dato. null obliga a la
    // vista a decir «no hay medida».
    expect(leerSonda({ fecha: FECHA, desde: '08:00', hasta: '20:00' })).toBeNull();
  });

  it('una franja sin horas registradas también devuelve null', () => {
    sembrar({ [`${FECHA}T09`]: { php: { n: 10, ok: 10 } } });
    expect(leerSonda({ fecha: FECHA, desde: '14:00', hasta: '16:00' })).toBeNull();
  });
});

describe('El rebote cuenta como fallo de Go', () => {
  beforeEach(() => {
    sembrar({
      [`${FECHA}T10`]: {
        go:       { n: 90, ok: 90 },
        respaldo: { n: 10, ok: 10 },  // Go no supo; PHP lo sirvió con 200
        php:      { n: 200, ok: 198 },
      },
    });
  });

  it('el denominador de Go incluye los rebotes', () => {
    const d = leerSonda({ fecha: FECHA, desde: '10:00', hasta: '10:00' });
    expect(d.total.go.intentos).toBe(100); // 90 + 10, no 90
    expect(d.total.go.exitos).toBe(90);
  });

  it('el ratio de Go es 90 %, no 100 %', () => {
    const d = leerSonda({ fecha: FECHA, desde: '10:00', hasta: '10:00' });
    expect(d.horas[0].go.ratio).toBeCloseTo(0.9, 6);
  });

  it('los rebotes NO se suman a PHP: PHP no pidió ese trabajo', () => {
    const d = leerSonda({ fecha: FECHA, desde: '10:00', hasta: '10:00' });
    expect(d.total.php.intentos).toBe(200);
  });

  it('«lo que vio el cajero» sí cuenta el rebote como acierto', () => {
    // Las dos cifras conviven a propósito: el motor falló el 10 %, el usuario
    // no vio ni un error. Confundirlas es el fallo que nadie denuncia.
    const d = leerSonda({ fecha: FECHA, desde: '10:00', hasta: '10:00' });
    expect(d.total.visto_por_el_usuario).toBeCloseTo(298 / 300, 6);
    expect(d.total.cuota_respaldo).toBeCloseTo(0.1, 6);
  });
});

describe('Sin cabecera no es cero: es que el interruptor no está puesto', () => {
  it('respuestas_con_cabecera vale 0 cuando todo fue PHP directo', () => {
    sembrar({ [`${FECHA}T11`]: { php: { n: 500, ok: 497 } } });
    const d = leerSonda({ fecha: FECHA, desde: '08:00', hasta: '20:00' });
    expect(d.respuestas_con_cabecera).toBe(0);
    expect(d.total.peticiones).toBe(500);
    // La hora no lleva fila de Go: la vista pinta una raya, no un 0.
    expect(d.horas[0].go).toBeNull();
  });
});

describe('La franja horaria', () => {
  beforeEach(() => {
    sembrar({
      [`${FECHA}T08`]: { php: { n: 10, ok: 10 } },
      [`${FECHA}T12`]: { php: { n: 20, ok: 19 } },
      [`${FECHA}T19`]: { php: { n: 30, ok: 30 } },
      ['2026-09-10T12']: { php: { n: 999, ok: 999 } }, // otro día: no entra
    });
  });

  it('incluye las dos horas de los extremos', () => {
    const d = leerSonda({ fecha: FECHA, desde: '08:00', hasta: '19:00' });
    expect(d.total.peticiones).toBe(60);
    expect(d.horas.map((h) => h.hora)).toEqual(['08', '12', '19']);
  });

  it('recorta de verdad: 11–13 deja fuera las 08 y las 19', () => {
    const d = leerSonda({ fecha: FECHA, desde: '11:00', hasta: '13:00' });
    expect(d.total.peticiones).toBe(20);
  });

  it('no mezcla días', () => {
    const d = leerSonda({ fecha: FECHA, desde: '00:00', hasta: '23:00' });
    expect(d.total.peticiones).toBe(60);
  });
});

describe('La tabla de fallos cruza Go contra PHP', () => {
  it('un fallo que también ocurre en PHP llega con su columna de control', () => {
    sembrar(
      { [`${FECHA}T12`]: { go: { n: 100, ok: 95 }, php: { n: 300, ok: 290 } } },
      {
        '500|/api/reports/bestsellers': { n: 14, horas: ['12'], ruta: '/api/reports/bestsellers', codigo: 500, motor: 'go' },
        'php|404|/api/customers/:id':   { n: 71, horas: ['12'], ruta: '/api/customers/:id', codigo: 404, motor: 'php' },
        '404|/api/customers/:id':       { n: 6,  horas: ['12'], ruta: '/api/customers/:id', codigo: 404, motor: 'go' },
      },
    );
    const d = leerSonda({ fecha: FECHA, desde: '08:00', hasta: '20:00' });
    const porRuta = Object.fromEntries(d.fallos.map((f) => [f.ruta, f]));

    // Sólo revienta en Go → es el motor nuevo.
    expect(porRuta['/api/reports/bestsellers'].en_php).toBe(0);
    // También pasa en PHP → no es argumento para apagar nada.
    expect(porRuta['/api/customers/:id'].en_php).toBe(71);
    // Las filas de PHP no se listan por sí solas: son la columna de control.
    expect(d.fallos.filter((f) => f.motor === 'php')).toHaveLength(0);
  });

  it('el rebote se marca como tal, no como un código de error', () => {
    sembrar(
      { [`${FECHA}T12`]: { go: { n: 50, ok: 50 }, respaldo: { n: 43, ok: 43 } } },
      { 'rebote|/api/apphub/apps/bi-commercial/kpis': { n: 43, horas: ['12'], ruta: '/api/apphub/apps/bi-commercial/kpis', codigo: 'rebote', motor: 'respaldo' } },
    );
    const d = leerSonda({ fecha: FECHA, desde: '08:00', hasta: '20:00' });
    expect(d.fallos[0].rebote).toBe(true);
    expect(d.fallos[0].en_go).toBe(43);
  });
});
