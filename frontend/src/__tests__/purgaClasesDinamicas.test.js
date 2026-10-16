import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { clasesDePos } from '../services/posDesignerService.js';
import { clasesDeArmazon } from '../services/temasService.js';

// ══════════════════════════════════════════════════════════════════════════
// El build PURGA el CSS que no ve usado, escaneando los fuentes en busca de
// nombres de clase escritos literalmente. Las clases que se arman con
// plantilla («posd-sin-» + el id del bloque) no aparecen en ningún fichero, así
// que la purga se las lleva.
//
// Y el fallo no avisa: el JSX pone la clase, la clase se queda sin regla, y la
// pantalla sigue exactamente igual. Ni error en consola ni nada que mirar.
// Pasó de verdad con cuatro de los siete bloques ocultables del POS: se
// guardaban bien, se aplicaban bien, y no se veía nada.
//
// La defensa es la lista protegida de purgecss.micro.js. Esta prueba vigila que
// siga cubriendo TODO prefijo que los servicios generen en tiempo de ejecución.
// ══════════════════════════════════════════════════════════════════════════

const config = readFileSync(new URL('../../purgecss.micro.js', import.meta.url), 'utf8');

/** Los prefijos protegidos que declara la configuración, como /^x-/ */
const protegidos = [...config.matchAll(/\/\^([a-z0-9-]+)\//g)].map(m => m[1]);

function prefijoDe(clase) {
  const partes = clase.split('-');
  // «posd-sin-totales» → prueba «posd-», «posd-sin-»…
  return partes.map((_, i) => partes.slice(0, i + 1).join('-') + '-');
}

const cubierta = (clase) => prefijoDe(clase).some(p => protegidos.includes(p));

describe('la purga de CSS no puede llevarse las clases dinámicas', () => {
  it('cubre todas las del diseñador del POS', () => {
    const clases = clasesDePos({
      densidad: 'amplia', ancho: 'ancho', caja: 'compacta',
      ocultos: ['bestsellers', 'totales', 'descuentos', 'vuelto', 'fidelizacion', 'chips', 'serie'],
    }).split(' ');

    expect(clases.length).toBeGreaterThan(5);
    clases.forEach(c => {
      expect(cubierta(c), `«${c}» no está protegida en purgecss.micro.js`).toBe(true);
    });
  });

  it('cubre todas las de la composición del armazón', () => {
    const clases = clasesDeArmazon({
      lado: 'derecha', menu: 'iconos', barra: 'oculta', lienzo: 'centrado',
    }).split(' ');

    expect(clases.length).toBeGreaterThan(3);
    clases.forEach(c => {
      expect(cubierta(c), `«${c}» no está protegida en purgecss.micro.js`).toBe(true);
    });
  });

  it('cubre las de la capa móvil', () => {
    // `ListaMovil` arma el filo de color y el tono del importe con plantilla:
    // `mv-borde-${tono}`, `mv-tono-${tono}`. El sufijo no aparece literal en
    // ningún fuente, así que sin protección la purga se lleva la regla y la
    // tarjeta pierde su estado sin que nadie se entere — el mismo fallo mudo de
    // los bloques del POS.
    const tonos = ['danger', 'warning', 'success', 'info', 'primary', 'muted'];
    const clases = [
      ...tonos.map(t => `mv-borde-${t}`),
      ...tonos.map(t => `mv-tono-${t}`),
      'mv-tarjeta', 'mv-lista', 'mv-hoja', 'mv-en-tarjetas', 'mv-filtros-boton',
    ];
    clases.forEach(c => {
      expect(cubierta(c), `«${c}» no está protegida en purgecss.micro.js`).toBe(true);
    });
  });

  it('la configuración de purga declara prefijos, no está vacía', () => {
    // Si alguien vacía la lista, las dos pruebas de arriba pasarían de golpe a
    // fallar; esta explica por qué.
    expect(protegidos.length).toBeGreaterThan(10);
    expect(protegidos).toContain('posd-');
    expect(protegidos).toContain('tema-');
    expect(protegidos).toContain('mv-');
  });
});
