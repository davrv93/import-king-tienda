import { describe, it, expect } from 'vitest';
import {
  BLOQUES, ESENCIALES, OCULTABLES, DENSIDADES, ANCHOS_PANEL, CAJAS, CONFIG_POR_DEFECTO,
  clasesDePos, disenoDeEmpresa, estiloDePos, normalizar,
} from '../services/posDesignerService.js';

// Lo que estas pruebas cuidan es UNA cosa: que no se pueda ocultar un bloque
// del que depende cobrar. La pantalla ya no los ofrece, pero la configuración
// viaja por la base de datos y puede traer cualquier cosa —una versión
// anterior, una edición a mano, un copiar y pegar—. Una validación que solo
// vive en el formulario es una sugerencia; esta es la regla.

describe('catálogo de bloques del POS', () => {
  it('separa ocultables de esenciales sin solaparse', () => {
    expect(OCULTABLES.length + ESENCIALES.length).toBe(BLOQUES.length);
    const ids = BLOQUES.map(b => b.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('cada bloque declara su selector y su explicación', () => {
    BLOQUES.forEach(b => {
      expect(b.sel, b.id).toBeTruthy();
      expect(b.desc, b.id).toBeTruthy();
    });
  });

  it('marca como esenciales los que son el único camino para cobrar', () => {
    const ids = ESENCIALES.map(b => b.id);
    ['cobrar', 'carrito', 'busqueda', 'resultados', 'medios', 'caja']
      .forEach(id => expect(ids, `${id} debe ser intocable`).toContain(id));
  });
});

describe('normalizar', () => {
  it('descarta un bloque esencial aunque venga en la lista', () => {
    // Este es el caso que importa: la config llega de la base con «cobrar»
    // dentro. Si pasara, el POS quedaría sin forma de cobrar.
    const n = normalizar({ ocultos: ['cobrar', 'carrito', 'totales'] });
    expect(n.ocultos).toEqual(['totales']);
  });

  it('descarta ids que no existen', () => {
    expect(normalizar({ ocultos: ['inventado', 'totales'] }).ocultos).toEqual(['totales']);
  });

  it('cae a los valores por defecto ante basura', () => {
    expect(normalizar(null)).toEqual(CONFIG_POR_DEFECTO);
    expect(normalizar('no soy un objeto')).toEqual(CONFIG_POR_DEFECTO);
    expect(normalizar({ densidad: 'gigante', ancho: 'kilometrico', ocultos: 'nope' }))
      .toEqual(CONFIG_POR_DEFECTO);
  });

  it('respeta una configuración válida', () => {
    const n = normalizar({ densidad: 'amplia', ancho: 'ancho', caja: 'compacta', ocultos: ['vuelto'] });
    expect(n).toEqual({ densidad: 'amplia', ancho: 'ancho', caja: 'compacta', ocultos: ['vuelto'] });
  });

  it('el selector de caja cae en «tarjeta» ante un valor inventado', () => {
    // El valor por defecto es el de siempre: nadie se encuentra el POS
    // cambiado sin haberlo pedido.
    expect(normalizar({ caja: 'gigante' }).caja).toBe('tarjeta');
    expect(CAJAS.map(c => c.id)).toContain('compacta');
  });
});

describe('clasesDePos', () => {
  it('no emite jamás una clase para ocultar un bloque esencial', () => {
    const clases = clasesDePos({ ocultos: ['cobrar', 'medios', 'busqueda'] });
    ESENCIALES.forEach(b => {
      expect(clases, `no debe salir posd-sin-${b.id}`).not.toContain(`posd-sin-${b.id}`);
    });
  });

  it('emite la clase de densidad y las de los bloques ocultados', () => {
    const clases = clasesDePos({ densidad: 'comoda', ocultos: ['totales', 'vuelto'] });
    expect(clases).toContain('posd-densidad-comoda');
    expect(clases).toContain('posd-sin-totales');
    expect(clases).toContain('posd-sin-vuelto');
  });

  it('sin nada oculto deja solo la raíz, la densidad y la caja', () => {
    expect(clasesDePos({}).split(' ').sort())
      .toEqual(['posd', 'posd-caja-tarjeta', 'posd-densidad-compacta']);
  });

  it('emite la clase del selector de caja compacto', () => {
    expect(clasesDePos({ caja: 'compacta' })).toContain('posd-caja-compacta');
  });
});

describe('estiloDePos', () => {
  it('traduce densidad y anchura a variables CSS', () => {
    const e = estiloDePos({ densidad: 'amplia', ancho: 'estrecho' });
    expect(e['--posd-gap']).toBe(DENSIDADES.find(d => d.id === 'amplia').gap);
    expect(e['--posd-aside']).toBe(ANCHOS_PANEL.find(a => a.id === 'estrecho').valor);
  });

  it('con configuración inválida devuelve las medidas por defecto', () => {
    const e = estiloDePos({ densidad: 'x', ancho: 'y' });
    expect(e['--posd-gap']).toBe(DENSIDADES.find(d => d.id === 'compacta').gap);
    expect(e['--posd-aside']).toBe(ANCHOS_PANEL.find(a => a.id === 'normal').valor);
  });
});

describe('disenoDeEmpresa', () => {
  it('devuelve null si la app no tiene configuración', () => {
    // null es la señal de «no toques nada»: el POS queda exactamente como venía.
    expect(disenoDeEmpresa({})).toBeNull();
    expect(disenoDeEmpresa(null)).toBeNull();
    expect(disenoDeEmpresa({ temas: { familia: 'glass' } })).toBeNull();
  });

  it('lee y normaliza lo guardado por la empresa', () => {
    const d = disenoDeEmpresa({ 'pos-designer': { densidad: 'comoda', ocultos: ['cobrar', 'totales'] } });
    expect(d.densidad).toBe('comoda');
    expect(d.ocultos).toEqual(['totales']);
  });
});
