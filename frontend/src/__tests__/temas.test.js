// @vitest-environment jsdom
//
// aplicarTema escribe en <html>, así que estas pruebas necesitan un DOM. El
// resto del archivo es lógica pura y correría igual sin él.
import { describe, it, expect, beforeEach } from 'vitest';
import {
  ANCHOS_MENU, BARRAS, COMPOSICION_POR_DEFECTO, FAMILIAS, LADOS, LIENZOS, TOKENS, VARIANTES,
  aplicarTema, clasesDeArmazon, estiloDeArmazon, familia, limpiarVariante, menuArriba,
  normalizarComposicion, sanearTokens, temaDeEmpresa, variante,
} from '../services/temasService.js';

// Estas pruebas existen por un fallo concreto: temaDeEmpresa recibía la LISTA
// de apps activas (que son cadenas) y hacía `.find(a => a.slug === …)`. Sobre
// cadenas eso es siempre undefined, así que el tema de la empresa no se
// aplicaba nunca — sin error, sin aviso, y con una pantalla perfectamente
// correcta en el tema de fábrica. Un fallo que no se ve no lo encuentra nadie
// mirando; lo encuentra una prueba.

describe('catálogo de temas', () => {
  it('no ofrece ninguna familia sin identificador', () => {
    FAMILIAS.forEach((f) => {
      expect(f.id, JSON.stringify(f)).toBeTruthy();
      expect(f.label).toBeTruthy();
      expect(Array.isArray(f.muestra)).toBe(true);
    });
  });

  it('no repite identificadores de familia', () => {
    const ids = FAMILIAS.map((f) => f.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('familia() devuelve null para un tema que no existe', () => {
    // «sage» se ofrecía en la barra lateral y no tenía una sola línea de CSS.
    expect(familia('sage')).toBeNull();
    expect(familia('clinical')).not.toBeNull();
  });

  it('toda variante usa solo tokens declarados', () => {
    const permitidos = TOKENS.map((t) => t.id);
    VARIANTES.forEach((v) => {
      Object.keys(v.tokens).forEach((k) => {
        expect(permitidos, `variante ${v.id} usa ${k}`).toContain(k);
      });
    });
  });

  it('variante() cae en «original» si el id no existe', () => {
    expect(variante('no-existe').id).toBe('original');
  });
});

describe('sanearTokens', () => {
  it('deja pasar colores y medidas', () => {
    expect(sanearTokens({ '--primary': '#5b21b6', '--radius': '18px' }))
      .toEqual({ '--primary': '#5b21b6', '--radius': '18px' });
  });

  it('descarta tokens que no están en la lista', () => {
    expect(sanearTokens({ '--display': 'none', '--primary': '#000000' }))
      .toEqual({ '--primary': '#000000' });
  });

  it('descarta valores que podrían cerrar la declaración CSS', () => {
    // Estos valores llegan de la base de datos y acaban dentro de una
    // propiedad CSS: si pasara uno con `;` o `}` se podría escribir CSS suelto.
    expect(sanearTokens({ '--primary': 'red; } body { display:none' })).toEqual({});
    expect(sanearTokens({ '--bg': 'url(http://x/y.png)' })).toEqual({});
    expect(sanearTokens({ '--radius': '10px !important' })).toEqual({});
  });

  it('aguanta basura sin reventar', () => {
    expect(sanearTokens(null)).toEqual({});
    expect(sanearTokens('no soy un objeto')).toEqual({});
    expect(sanearTokens({ '--primary': '' })).toEqual({});
  });
});

describe('temaDeEmpresa', () => {
  it('lee el MAPA de ajustes por slug', () => {
    const cfg = temaDeEmpresa({
      temas: { familia: 'glass', variante: 'suave', tokens: { '--radius': '18px' } },
    });
    expect(cfg).not.toBeNull();
    expect(cfg.familia).toBe('glass');
    expect(cfg.tokens).toEqual({ '--radius': '18px' });
  });

  it('devuelve null si la empresa no configuró nada', () => {
    expect(temaDeEmpresa({})).toBeNull();
    expect(temaDeEmpresa(null)).toBeNull();
    expect(temaDeEmpresa({ otraApp: { familia: 'glass' } })).toBeNull();
  });

  it('ignora una familia inventada en vez de aplicarla', () => {
    const cfg = temaDeEmpresa({ temas: { familia: 'inventada', tokens: { '--radius': '8px' } } });
    expect(cfg.familia).toBeNull();
  });

  it('forzar es false salvo que valga exactamente true', () => {
    expect(temaDeEmpresa({ temas: { familia: 'glass' } }).forzar).toBe(false);
    expect(temaDeEmpresa({ temas: { familia: 'glass', forzar: 'si' } }).forzar).toBe(false);
    expect(temaDeEmpresa({ temas: { familia: 'glass', forzar: true } }).forzar).toBe(true);
  });
});

describe('aplicarTema', () => {
  beforeEach(() => {
    document.documentElement.removeAttribute('data-theme');
    limpiarVariante();
  });

  it('pone la familia y los tokens', () => {
    aplicarTema('glass', { '--radius': '18px' });
    expect(document.documentElement.dataset.theme).toBe('glass');
    expect(document.documentElement.style.getPropertyValue('--radius')).toBe('18px');
  });

  it('no deja pegados los tokens de la variante anterior', () => {
    // Pasar de una variante con dos tokens a otra con uno dejaba el sobrante
    // puesto, y el resultado no era ninguna de las dos.
    aplicarTema('glass', { '--radius': '18px', '--bg': '#ffffff' });
    aplicarTema('glass', { '--radius': '4px' });
    expect(document.documentElement.style.getPropertyValue('--radius')).toBe('4px');
    expect(document.documentElement.style.getPropertyValue('--bg')).toBe('');
  });

  it('con familia null respeta la que ya estuviera puesta', () => {
    aplicarTema('elegant', {});
    aplicarTema(null, { '--radius': '2px' });
    expect(document.documentElement.dataset.theme).toBe('elegant');
    expect(document.documentElement.style.getPropertyValue('--radius')).toBe('2px');
  });

  it('ignora una familia que no existe', () => {
    aplicarTema('glass', {});
    aplicarTema('sage', {});
    expect(document.documentElement.dataset.theme).toBe('glass');
  });
});

describe('composición del armazón', () => {
  it('cae a los valores por defecto ante basura', () => {
    expect(normalizarComposicion(null)).toEqual(COMPOSICION_POR_DEFECTO);
    // Ojo con el ejemplo: «arriba» era basura cuando solo había dos lados y hoy
    // es una posición válida. La prueba lo cazó al añadirla, que es para lo que
    // está.
    expect(normalizarComposicion({ lado: 'abajo', menu: 'gigante' })).toEqual(COMPOSICION_POR_DEFECTO);
  });

  it('respeta una composición válida', () => {
    const c = normalizarComposicion({ lado: 'derecha', menu: 'iconos', barra: 'oculta', lienzo: 'centrado' });
    expect(c).toEqual({ lado: 'derecha', menu: 'iconos', barra: 'oculta', lienzo: 'centrado' });
  });

  it('emite una clase por cada decisión', () => {
    const clases = clasesDeArmazon({ lado: 'derecha', menu: 'iconos', barra: 'suelta', lienzo: 'centrado' });
    ['tema-comp', 'tema-menu-derecha', 'tema-menu-iconos', 'tema-barra-suelta', 'tema-lienzo-centrado']
      .forEach(c => expect(clases).toContain(c));
  });

  it('traduce el ancho del menú a la variable que ya usaba el armazón', () => {
    // --sidebar existía desde antes: recomponer el menú no necesitó inventar
    // ninguna variable nueva.
    expect(estiloDeArmazon({ menu: 'iconos' })['--sidebar'])
      .toBe(ANCHOS_MENU.find(a => a.id === 'iconos').valor);
    expect(estiloDeArmazon({})['--sidebar'])
      .toBe(ANCHOS_MENU.find(a => a.id === 'normal').valor);
  });

  it('las opciones declaran etiqueta y explicación', () => {
    [...LADOS, ...ANCHOS_MENU, ...BARRAS, ...LIENZOS].forEach(o => {
      expect(o.label, o.id).toBeTruthy();
      expect(o.desc, o.id).toBeTruthy();
    });
  });

  it('una empresa que solo cambió la composición sigue contando como configurada', () => {
    // Antes esto devolvía null si no había color, así que mover el menú de
    // lado se guardaba bien y no se veía nunca.
    const cfg = temaDeEmpresa({ temas: { composicion: { lado: 'derecha' } } });
    expect(cfg).not.toBeNull();
    expect(cfg.composicion.lado).toBe('derecha');
  });

  it('sin composición guardada devuelve null y el armazón no se toca', () => {
    expect(temaDeEmpresa({ temas: { familia: 'glass' } }).composicion).toBeNull();
  });
});

describe('menú arriba', () => {
  it('es una de las tres posiciones ofrecidas', () => {
    expect(LADOS.map(l => l.id)).toEqual(['izquierda', 'derecha', 'arriba']);
  });

  it('menuArriba() solo es cierto con el menú en horizontal', () => {
    expect(menuArriba({ lado: 'arriba' })).toBe(true);
    expect(menuArriba({ lado: 'izquierda' })).toBe(false);
    expect(menuArriba({ lado: 'derecha' })).toBe(false);
    // Ante basura, la posición por defecto: nunca en horizontal por accidente,
    // porque ese modo además fuerza todos los grupos del menú abiertos.
    expect(menuArriba(null)).toBe(false);
    expect(menuArriba({ lado: 'abajo' })).toBe(false);
  });

  it('emite su propia clase', () => {
    expect(clasesDeArmazon({ lado: 'arriba' })).toContain('tema-menu-arriba');
  });
});
