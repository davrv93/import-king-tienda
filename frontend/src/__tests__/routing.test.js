/**
 * Tests unitarios del sistema de rutas jerárquicas (PLAN_RUTAS_JERARQUICAS).
 *
 * Cubre:
 *   - pathFor / viewForPath / parentFor / parentViewFor
 *   - uriFor / viewFor (mapeo id plano ↔ vista lógica)
 *   - resolveBase (traducción de hash → id plano válido)
 *   - hasHierarchicalRoutes
 *   - Comportamiento de verticales sin paths (farmacia)
 *   - Roundtrips uriFor ↔ viewFor, pathFor ↔ viewForPath
 */
import { describe, it, expect } from 'vitest';
import { getActiveVertical, allVerticalRouteIds } from '../verticals/index.js';

// ══════════════════════════════════════════════════════════════════════════════
// Helpers — replican la lógica de useHashRoute sin depender de React
// ══════════════════════════════════════════════════════════════════════════════

/** resolveBase: traduce hash → id plano válido */
function resolveBase(raw, validIds, translator) {
  if (!raw) return null;
  if (validIds.includes(raw)) return raw;
  if (translator?.viewForPath && translator?.uriFor) {
    const logicalView = translator.viewForPath(raw);
    if (logicalView) {
      const flatId = translator.uriFor(logicalView);
      if (flatId && validIds.includes(flatId)) return flatId;
    }
  }
  return null;
}

/** resolveBase con fallback viewFor→uriFor para ids planos no registrados */
function resolveBaseWithFallback(raw, validIds, translator) {
  if (!raw) return null;
  if (validIds.includes(raw)) return raw;
  if (translator?.viewForPath && translator?.uriFor) {
    const logicalView = translator.viewForPath(raw);
    if (logicalView) {
      const flatId = translator.uriFor(logicalView);
      if (flatId && validIds.includes(flatId)) return flatId;
    }
  }
  // Fallback: flat id no en validIds → viewFor → uriFor
  if (translator?.viewFor && translator?.uriFor) {
    const logical = translator.viewFor(raw);
    if (logical && logical !== raw) {
      const flatId = translator.uriFor(logical);
      if (flatId && validIds.includes(flatId)) return flatId;
    }
  }
  return null;
}

// ══════════════════════════════════════════════════════════════════════════════
// Frigorífico — vertical con rutas jerárquicas
// ══════════════════════════════════════════════════════════════════════════════

describe('Frigorífico — finalize()', () => {
  const V = getActiveVertical();

  it('hasHierarchicalRoutes es true', () => {
    expect(V.hasHierarchicalRoutes).toBe(true);
  });

  it('construye __viewByUri y __uriByView', () => {
    expect(V.__viewByUri).toBeInstanceOf(Map);
    expect(V.__uriByView).toBeInstanceOf(Map);
  });

  it('construye __pathByView y __viewByPath', () => {
    expect(V.__pathByView).toBeInstanceOf(Map);
    expect(V.__viewByPath).toBeInstanceOf(Map);
  });
});

describe('Frigorífico — pathFor()', () => {
  const V = getActiveVertical();

  it('pathFor("frigo_dashboard") → "/"', () => {
    expect(V.pathFor('frigo_dashboard')).toBe('/');
  });

  it('pathFor("pos") → "/pos"', () => {
    expect(V.pathFor('pos')).toBe('/pos');
  });

  it('pathFor("cash") → "/caja"', () => {
    expect(V.pathFor('cash')).toBe('/caja');
  });

  it('pathFor("creditos_hub") → "/creditos"', () => {
    expect(V.pathFor('creditos_hub')).toBe('/creditos');
  });

  it('pathFor("credito_cliente_detalle") → "/creditos/cliente/:id"', () => {
    expect(V.pathFor('credito_cliente_detalle')).toBe('/creditos/cliente/:id');
  });

  it('pathFor("sales") → "/reportes/ventas" (reportsSubmenu gana por view)', () => {
    expect(V.pathFor('sales')).toBe('/reportes/ventas');
  });

  it('pathFor("frigo_ventas") → "/reportes/ventas-producto"', () => {
    expect(V.pathFor('frigo_ventas')).toBe('/reportes/ventas-producto');
  });

  it('pathFor("vista_inexistente") → null', () => {
    expect(V.pathFor('vista_inexistente')).toBeNull();
  });
});

describe('Frigorífico — viewForPath()', () => {
  const V = getActiveVertical();

  it('viewForPath("/") → "frigo_dashboard"', () => {
    expect(V.viewForPath('/')).toBe('frigo_dashboard');
  });

  it('viewForPath("/creditos") → "creditos_hub"', () => {
    expect(V.viewForPath('/creditos')).toBe('creditos_hub');
  });

  it('viewForPath("/creditos/cliente/:id") → "credito_cliente_detalle"', () => {
    expect(V.viewForPath('/creditos/cliente/:id')).toBe('credito_cliente_detalle');
  });

  it('viewForPath("/reportes/ventas") → "sales"', () => {
    expect(V.viewForPath('/reportes/ventas')).toBe('sales');
  });

  it('viewForPath("/ruta/que/no/existe") → null', () => {
    expect(V.viewForPath('/ruta/que/no/existe')).toBeNull();
  });
});

describe('Frigorífico — parentFor()', () => {
  const V = getActiveVertical();

  // deriveParent quita el último segmento que contiene ':'
  // El padre es el ancestro más cercano que SEA una ruta declarada.
  // '/creditos/cliente' no existe como pantalla; se sigue subiendo hasta
  // '/creditos'. Con el padre anterior, «Volver» apuntaba a la nada.
  it('parentFor("/creditos/cliente/:id") → "/creditos"', () => {
    expect(V.parentFor('/creditos/cliente/:id')).toBe('/creditos');
  });

  it('parentFor con path CONCRETO: "/creditos/cliente/2" → "/creditos"', () => {
    expect(V.parentFor('/creditos/cliente/2')).toBe('/creditos');
  });

  it('parentFor("/reportes/ventas") → null (sin :param)', () => {
    expect(V.parentFor('/reportes/ventas')).toBeNull();
  });

  it('parentFor("/creditos") → null (sin :param)', () => {
    expect(V.parentFor('/creditos')).toBeNull();
  });

  it('parentFor("/pos") → null (sin :param)', () => {
    expect(V.parentFor('/pos')).toBeNull();
  });
});

describe('Frigorífico — parentViewFor()', () => {
  const V = getActiveVertical();

  it('parentViewFor("credito_cliente_detalle") → "/creditos"', () => {
    expect(V.parentViewFor('credito_cliente_detalle')).toBe('/creditos');
  });

  it('parentViewFor("creditos_hub") → null (no tiene parent)', () => {
    expect(V.parentViewFor('creditos_hub')).toBeNull();
  });
});

describe('Frigorífico — uriFor()', () => {
  const V = getActiveVertical();

  it('uriFor("creditos_hub") → "fg_creditos" (navItem gana sobre reportsSubmenu)', () => {
    expect(V.uriFor('creditos_hub')).toBe('fg_creditos');
  });

  it('uriFor("pos") → "fg_pos"', () => {
    expect(V.uriFor('pos')).toBe('fg_pos');
  });

  it('uriFor("frigo_dashboard") → "fg_home"', () => {
    expect(V.uriFor('frigo_dashboard')).toBe('fg_home');
  });

  it('uriFor("credito_cliente_detalle") → "fg_credito_cliente"', () => {
    expect(V.uriFor('credito_cliente_detalle')).toBe('fg_credito_cliente');
  });

  it('uriFor("sales") → "fg_rep_ventas" (solo en reportsSubmenu)', () => {
    expect(V.uriFor('sales')).toBe('fg_rep_ventas');
  });
});

describe('Frigorífico — viewFor()', () => {
  const V = getActiveVertical();

  it('viewFor("fg_creditos") → "creditos_hub"', () => {
    expect(V.viewFor('fg_creditos')).toBe('creditos_hub');
  });

  it('viewFor("fg_pos") → "pos"', () => {
    expect(V.viewFor('fg_pos')).toBe('pos');
  });

  it('viewFor("fg_credito_cliente") → "credito_cliente_detalle"', () => {
    expect(V.viewFor('fg_credito_cliente')).toBe('credito_cliente_detalle');
  });

  it('viewFor("fg_rep_ventas") → "sales"', () => {
    expect(V.viewFor('fg_rep_ventas')).toBe('sales');
  });

  it('viewFor("id_inexistente") → "id_inexistente" (fallback)', () => {
    expect(V.viewFor('id_inexistente')).toBe('id_inexistente');
  });
});

// ══════════════════════════════════════════════════════════════════════════════
// matchPath — empareja un path CONCRETO contra los patrones declarados
// ══════════════════════════════════════════════════════════════════════════════

describe('matchPath()', () => {
  const V = getActiveVertical();

  it('path estático: "/creditos" → creditos_hub, sin params', () => {
    expect(V.matchPath('/creditos')).toEqual({
      view: 'creditos_hub', params: {}, path: '/creditos',
    });
  });

  it('path con parámetro: "/creditos/cliente/2" extrae id', () => {
    const m = V.matchPath('/creditos/cliente/2');
    expect(m.view).toBe('credito_cliente_detalle');
    expect(m.params).toEqual({ id: '2' });
    expect(m.path).toBe('/creditos/cliente/:id');
  });

  it('el parámetro no tiene por qué ser numérico', () => {
    expect(V.matchPath('/creditos/cliente/abc').params).toEqual({ id: 'abc' });
  });

  it('decodifica el parámetro percent-encoded', () => {
    expect(V.matchPath('/creditos/cliente/a%20b').params).toEqual({ id: 'a b' });
  });

  it('parámetro vacío NO coincide: "/creditos/cliente/" → null', () => {
    expect(V.matchPath('/creditos/cliente/')).toBeNull();
  });

  it('faltando el segmento del parámetro → null', () => {
    expect(V.matchPath('/creditos/cliente')).toBeNull();
  });

  it('sobran segmentos → null', () => {
    expect(V.matchPath('/creditos/cliente/2/extra')).toBeNull();
  });

  it('path inexistente → null', () => {
    expect(V.matchPath('/nada/de/nada')).toBeNull();
  });

  it('null / vacío → null', () => {
    expect(V.matchPath(null)).toBeNull();
    expect(V.matchPath('')).toBeNull();
  });
});

// ══════════════════════════════════════════════════════════════════════════════
// resolveBase — traducción de hash → id plano
// ══════════════════════════════════════════════════════════════════════════════

describe('resolveBase()', () => {
  const V = getActiveVertical();
  const validIds = V.navItems.map(n => n.id).concat(V.reportsSubmenu.map(r => r.id));

  it('id plano directo: "fg_creditos" → "fg_creditos"', () => {
    expect(resolveBase('fg_creditos', validIds, V)).toBe('fg_creditos');
  });

  it('slash path: "/creditos" → "fg_creditos"', () => {
    expect(resolveBase('/creditos', validIds, V)).toBe('fg_creditos');
  });

  it('slash path anidado: "/reportes/ventas" → "fg_rep_ventas"', () => {
    expect(resolveBase('/reportes/ventas', validIds, V)).toBe('fg_rep_ventas');
  });

  it('slash path con param: "/creditos/cliente/:id" → "fg_credito_cliente"', () => {
    expect(resolveBase('/creditos/cliente/:id', validIds, V)).toBe('fg_credito_cliente');
  });

  // Lo que recorre el usuario es un path CONCRETO, no el patrón. Probar solo
  // con ':id' dejaba pasar el bug: la búsqueda era exacta contra el Map, así
  // que '/creditos/cliente/2' no encontraba nada y el router caía al home.
  it('slash path CONCRETO: "/creditos/cliente/2" → "fg_credito_cliente"', () => {
    expect(resolveBase('/creditos/cliente/2', validIds, V)).toBe('fg_credito_cliente');
  });

  it('hash null → null', () => {
    expect(resolveBase(null, validIds, V)).toBeNull();
  });

  it('hash vacío → null', () => {
    expect(resolveBase('', validIds, V)).toBeNull();
  });

  it('hash desconocido → null', () => {
    expect(resolveBase('/ruta/totalmente/inesperada', validIds, V)).toBeNull();
  });

  it('flat id "fg_pos" (ya en validIds) → "fg_pos" directo', () => {
    expect(resolveBase('fg_pos', validIds, V)).toBe('fg_pos');
  });
});

describe('resolveBaseWithFallback()', () => {
  const V = getActiveVertical();
  const validIds = V.navItems.map(n => n.id).concat(V.reportsSubmenu.map(r => r.id));

  it('flat id "fg_creditos" (ya en validIds) → "fg_creditos" directo', () => {
    expect(resolveBaseWithFallback('fg_creditos', validIds, V)).toBe('fg_creditos');
  });

  // viewFor('cash') → 'cash' (fallback: no es un id conocido → retorna input)
  // Como logical === raw, el fallback NO se activa → null
  it('flat id "cash" → null (viewFor retorna input igual)', () => {
    expect(resolveBaseWithFallback('cash', validIds, V)).toBeNull();
  });

  it('vista lógica desconocida → null', () => {
    expect(resolveBaseWithFallback('vista_fantasma_xyz', validIds, V)).toBeNull();
  });
});

// ══════════════════════════════════════════════════════════════════════════════
// Farmacia — vertical SIN rutas jerárquicas
// ══════════════════════════════════════════════════════════════════════════════

describe('Farmacia — no tiene rutas jerárquicas', () => {
  it('no tiene paths en navItems', async () => {
    const { FARMACIA } = await import('../verticals/farmacia.js');
    const withPath = FARMACIA.navItems.filter(n => n.path);
    expect(withPath.length).toBe(0);
  });
});

// ══════════════════════════════════════════════════════════════════════════════
// allVerticalRouteIds — agrega IDs de todos los verticales
// ══════════════════════════════════════════════════════════════════════════════

describe('allVerticalRouteIds()', () => {
  it('incluye IDs de frigorífico', () => {
    const ids = allVerticalRouteIds();
    expect(ids).toContain('fg_creditos');
    expect(ids).toContain('fg_pos');
    expect(ids).toContain('fg_home');
  });

  it('incluye IDs de farmacia y market', () => {
    const ids = allVerticalRouteIds();
    // Farmacia usa ids como 'dashboard', 'pos', 'cash', etc.
    expect(ids).toContain('pos');
    expect(ids).toContain('dashboard');
  });

  it('retorna un array con items de todos los verticales', () => {
    const ids = allVerticalRouteIds();
    expect(ids.length).toBeGreaterThan(50);
  });
});

// ══════════════════════════════════════════════════════════════════════════════
// Roundtrip: uriFor ↔ viewFor
// ══════════════════════════════════════════════════════════════════════════════

describe('Roundtrip uriFor ↔ viewFor', () => {
  const V = getActiveVertical();

  it('uriFor(viewFor(id)) === id para todos los navItems', () => {
    for (const item of V.navItems) {
      const view = V.viewFor(item.id);
      const uri = V.uriFor(view);
      expect(uri).toBe(item.id);
    }
  });

  // Para reportsSubmenu que comparten view con navItems (p.ej. creditos_hub),
  // uriFor retorna el navItem ID (porque navItems sobrescribe en __uriByView).
  // Esto es BY DESIGN: el navItem es la ruta principal.
  it('uriFor(viewFor(id)) puede diferir para reportsSubmenu que comparten view', () => {
    const conflicting = V.reportsSubmenu.filter(r => {
      const view = V.viewFor(r.id);
      // Si navItems tiene el mismo view, uriFor retorna el navItem
      return V.navItems.some(n => (n.view || n.id) === view);
    });
    for (const item of conflicting) {
      const view = V.viewFor(item.id);
      const uri = V.uriFor(view);
      expect(uri).not.toBe(item.id); // navItem gana
    }
  });
});

// ══════════════════════════════════════════════════════════════════════════════
// Roundtrip: pathFor ↔ viewForPath
// ══════════════════════════════════════════════════════════════════════════════

describe('Roundtrip pathFor ↔ viewForPath', () => {
  const V = getActiveVertical();

  it('viewForPath(pathFor(view)) === view para items con path', () => {
    const withPath = [...V.navItems, ...V.reportsSubmenu].filter(i => i.path);
    for (const item of withPath) {
      const view = item.view || item.id;
      const path = V.pathFor(view);
      const resolved = V.viewForPath(path);
      expect(resolved).toBe(view);
    }
  });
});
