/**
 * Tests unitarios del ruteo jerárquico del build MICRO (core/microRouter.js).
 *
 * Cubre:
 *   - parseHash: vista sola, vista + detalle, tercer segmento (subId), barra
 *     final, query string, caracteres especiales, hash vacío
 *   - buildHash: codificación, descarte de segmentos vacíos, roundtrip
 *   - microMatchPath: qué resuelve y qué deja pasar (rutas de verticales)
 *   - store de etiquetas de detalle (setRouteDetailLabel / suscripción / tope)
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  parseHash,
  buildHash,
  microMatchPath,
  setRouteDetailLabel,
  getRouteDetailLabels,
  subscribeRouteDetailLabels,
} from '../core/microRouter.js';

// ══════════════════════════════════════════════════════════════════════════════
// parseHash — leer el hash
// ══════════════════════════════════════════════════════════════════════════════

describe('parseHash — hash → vista + parámetros', () => {
  it('#sales (vista sola) → vista sales, sin parámetros', () => {
    expect(parseHash('#sales')).toEqual({ segments: ['sales'], view: 'sales', params: {} });
  });

  it('sales sin almohadilla se lee igual que #sales', () => {
    expect(parseHash('sales')).toEqual({ segments: ['sales'], view: 'sales', params: {} });
  });

  it('#sales/123 → vista sales con detalle id=123', () => {
    expect(parseHash('#sales/123')).toEqual({
      segments: ['sales', '123'],
      view: 'sales',
      params: { id: '123' },
    });
  });

  it('#sales/123/pagos → tercer segmento entra como subId', () => {
    const r = parseHash('#sales/123/pagos');
    expect(r.view).toBe('sales');
    expect(r.params).toEqual({ id: '123', subId: 'pagos' });
  });

  it('un cuarto segmento no se pierde: cae en p3', () => {
    expect(parseHash('#sales/123/pagos/9').params).toEqual({ id: '123', subId: 'pagos', p3: '9' });
  });

  it('#sales/ (barra final) es la vista sola, no un detalle vacío', () => {
    expect(parseHash('#sales/')).toEqual({ segments: ['sales'], view: 'sales', params: {} });
  });

  it('#sales//123 (barras dobles) descarta el hueco y deja id=123', () => {
    expect(parseHash('#sales//123').params).toEqual({ id: '123' });
  });

  it('hash vacío → vista vacía y sin parámetros', () => {
    expect(parseHash('')).toEqual({ segments: [], view: '', params: {} });
    expect(parseHash('#')).toEqual({ segments: [], view: '', params: {} });
  });

  it('#sales?tab=anuladas → el query string entra como parámetro', () => {
    expect(parseHash('#sales?tab=anuladas')).toEqual({
      segments: ['sales'],
      view: 'sales',
      params: { tab: 'anuladas' },
    });
  });

  it('#sales/123?tab=pagos → convive el detalle del path con el query', () => {
    expect(parseHash('#sales/123?tab=pagos').params).toEqual({ id: '123', tab: 'pagos' });
  });

  it('si el query repite «id», gana el del path (#sales/123?id=999 → 123)', () => {
    expect(parseHash('#sales/123?id=999').params.id).toBe('123');
  });

  it('un id con espacio codificado (#customers/JUAN%20PEREZ) se decodifica', () => {
    expect(parseHash('#customers/JUAN%20PEREZ').params.id).toBe('JUAN PEREZ');
  });

  it('un id con barra codificada (%2F) NO se parte en dos segmentos', () => {
    const r = parseHash('#sales/B001%2F123');
    expect(r.segments).toEqual(['sales', 'B001/123']);
    expect(r.params.id).toBe('B001/123');
  });

  it('un id mal codificado (%E0%A4%A) no rompe: se devuelve tal cual', () => {
    expect(parseHash('#sales/%E0%A4%A').params.id).toBe('%E0%A4%A');
  });

  it('sin argumento lee la barra de direcciones (window.location.hash)', () => {
    const prev = globalThis.window;
    globalThis.window = { location: { hash: '#sales/777' } };
    try {
      expect(parseHash().params.id).toBe('777');
    } finally {
      if (prev === undefined) delete globalThis.window; else globalThis.window = prev;
    }
  });
});

// ══════════════════════════════════════════════════════════════════════════════
// buildHash — escribir el hash
// ══════════════════════════════════════════════════════════════════════════════

describe('buildHash — vista + detalle → hash', () => {
  it('buildHash("sales") → #sales', () => {
    expect(buildHash('sales')).toBe('#sales');
  });

  it('buildHash("sales", 123) → #sales/123 (acepta número)', () => {
    expect(buildHash('sales', 123)).toBe('#sales/123');
  });

  it('buildHash("sales", 123, "pagos") → #sales/123/pagos', () => {
    expect(buildHash('sales', 123, 'pagos')).toBe('#sales/123/pagos');
  });

  it('descarta segmentos vacíos, null y undefined', () => {
    expect(buildHash('sales', '', null, undefined)).toBe('#sales');
    expect(buildHash('sales', null, '123')).toBe('#sales/123');
  });

  it('el 0 SÍ es un id válido (no se descarta)', () => {
    expect(buildHash('sales', 0)).toBe('#sales/0');
  });

  it('codifica caracteres especiales: «B001/123» → B001%2F123', () => {
    expect(buildHash('sales', 'B001/123')).toBe('#sales/B001%2F123');
  });

  it('codifica espacios y acentos («José Pérez»)', () => {
    expect(buildHash('customers', 'José Pérez')).toBe('#customers/Jos%C3%A9%20P%C3%A9rez');
  });

  it('sin segmentos devuelve solo «#»', () => {
    expect(buildHash()).toBe('#');
  });

  it('ida y vuelta: lo que se escribe se vuelve a leer igual (ids con «/», «?» y «#»)', () => {
    for (const id of ['123', 'B001/123', 'a?b', 'a#b', 'José Pérez', 'a b/c']) {
      expect(parseHash(buildHash('sales', id)).params.id).toBe(id);
    }
  });
});

// ══════════════════════════════════════════════════════════════════════════════
// microMatchPath — qué resuelve el router micro y qué deja pasar
// ══════════════════════════════════════════════════════════════════════════════

describe('microMatchPath — traductor para useHashRoute', () => {
  it('«sales/123» → vista sales, id 123, path «sales/123»', () => {
    expect(microMatchPath('sales/123')).toEqual({
      view: 'sales',
      params: { id: '123' },
      path: 'sales/123',
    });
  });

  it('«sales» (un solo segmento) → null: lo resuelve el router de siempre', () => {
    expect(microMatchPath('sales')).toBeNull();
  });

  it('«sales/» (barra final) → null: sigue siendo la vista sola', () => {
    expect(microMatchPath('sales/')).toBeNull();
  });

  it('rutas de verticales («/creditos/cliente/5») → null: no son del micro', () => {
    expect(microMatchPath('/creditos/cliente/5')).toBeNull();
  });

  it('vacío, null o undefined → null (no rompe)', () => {
    expect(microMatchPath('')).toBeNull();
    expect(microMatchPath(null)).toBeNull();
    expect(microMatchPath(undefined)).toBeNull();
  });

  it('«sales/123/pagos» → vista sales con id y subId', () => {
    expect(microMatchPath('sales/123/pagos')).toEqual({
      view: 'sales',
      params: { id: '123', subId: 'pagos' },
      path: 'sales/123/pagos',
    });
  });

  it('«sales/123?tab=x» → el query viaja en params y el path queda limpio', () => {
    const m = microMatchPath('sales/123?tab=x');
    expect(m.params).toEqual({ id: '123', tab: 'x' });
    expect(m.path).toBe('sales/123');
  });

  it('acepta el hash con almohadilla («#sales/123»)', () => {
    expect(microMatchPath('#sales/123').view).toBe('sales');
  });

  it('no juzga si la vista existe: «loquesea/1» devuelve match (el hook valida)', () => {
    expect(microMatchPath('loquesea/1').view).toBe('loquesea');
  });
});

// ══════════════════════════════════════════════════════════════════════════════
// Etiquetas de detalle para los breadcrumbs
// ══════════════════════════════════════════════════════════════════════════════

describe('Etiquetas de detalle (breadcrumbs)', () => {
  beforeEach(() => {
    // El store no expone reset: se limpia superando el tope de 200 claves.
    for (let i = 0; i < 201; i += 1) setRouteDetailLabel(`limpieza/${i}`, `L${i}`);
  });

  it('guardar «NV01-000123» para sales/123 y leerlo de vuelta', () => {
    setRouteDetailLabel('sales/123', 'NV01-000123');
    expect(getRouteDetailLabels()['sales/123']).toBe('NV01-000123');
  });

  it('acepta la clave con almohadilla y la guarda sin ella', () => {
    setRouteDetailLabel('#sales/456', 'NV01-000456');
    expect(getRouteDetailLabels()['sales/456']).toBe('NV01-000456');
  });

  it('ignora etiquetas vacías o sin ruta (no ensucia el caché)', () => {
    const antes = getRouteDetailLabels();
    setRouteDetailLabel('sales/1', '');
    setRouteDetailLabel('', 'X');
    expect(getRouteDetailLabels()).toBe(antes);
  });

  it('avisa a los suscritos cuando entra una etiqueta nueva', () => {
    const spy = vi.fn();
    const off = subscribeRouteDetailLabels(spy);
    setRouteDetailLabel('sales/900', 'NV01-000900');
    expect(spy).toHaveBeenCalledTimes(1);
    off();
    setRouteDetailLabel('sales/901', 'NV01-000901');
    expect(spy).toHaveBeenCalledTimes(1); // ya no avisa tras desuscribirse
  });

  it('repetir la MISMA etiqueta no repinta (no avisa dos veces)', () => {
    const spy = vi.fn();
    const off = subscribeRouteDetailLabels(spy);
    setRouteDetailLabel('sales/902', 'igual');
    setRouteDetailLabel('sales/902', 'igual');
    expect(spy).toHaveBeenCalledTimes(1);
    off();
  });

  it('un suscriptor que revienta no tumba a los demás', () => {
    const ok = vi.fn();
    const offBad = subscribeRouteDetailLabels(() => { throw new Error('roto'); });
    const offOk = subscribeRouteDetailLabels(ok);
    expect(() => setRouteDetailLabel('sales/903', 'X')).not.toThrow();
    expect(ok).toHaveBeenCalled();
    offBad(); offOk();
  });

  it('el caché se vacía al pasar de 200 rutas (es caché de sesión, no una BD)', () => {
    for (let i = 0; i < 205; i += 1) setRouteDetailLabel(`x/${i}`, `E${i}`);
    expect(Object.keys(getRouteDetailLabels()).length).toBeLessThanOrEqual(201);
  });

  it('el snapshot es inmutable: cada cambio devuelve un objeto nuevo', () => {
    const antes = getRouteDetailLabels();
    setRouteDetailLabel('sales/904', 'NV01-000904');
    expect(getRouteDetailLabels()).not.toBe(antes);
    expect(antes['sales/904']).toBeUndefined();
  });
});
