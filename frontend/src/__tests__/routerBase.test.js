// @vitest-environment jsdom
// Base pública deducida: las instancias bajo alias del edge (/frigorifico,
// /frio, /boticaate…) apuntan su API a '/<alias>/api' y no declaran
// VITE_PUBLIC_BASE. El router debe escribir y leer rutas bajo ese alias, no
// en la raíz del dominio (donde vive la landing).
import { describe, it, expect, vi } from 'vitest';

async function cargar(env, path) {
  vi.resetModules();
  window.__PJG_ENV = env;
  window.history.replaceState(null, '', path);
  return import('../core/router.js');
}

describe('routeBase deducida del prefijo de la API', () => {
  it('usa /frigorifico/ cuando la API está en /frigorifico/api', async () => {
    const r = await cargar({ VITE_API_BASE_URL: '/frigorifico/api', VITE_PUBLIC_BASE: '' }, '/frigorifico/pos');
    expect(r.routeBase()).toBe('/frigorifico/');
    expect(r.readRouteString()).toBe('pos');
    r.writeRouteString('cash');
    expect(window.location.pathname).toBe('/frigorifico/cash');
  });

  it('respeta VITE_PUBLIC_BASE explícito por encima de la API', async () => {
    const r = await cargar({ VITE_API_BASE_URL: '/x/api', VITE_PUBLIC_BASE: '/staging/' }, '/staging/catalog');
    expect(r.routeBase()).toBe('/staging/');
    expect(r.readRouteString()).toBe('catalog');
  });

  it('en la raíz (API en /api) la base es /', async () => {
    const r = await cargar({ VITE_API_BASE_URL: '/api', VITE_PUBLIC_BASE: '' }, '/pos');
    expect(r.routeBase()).toBe('/');
    expect(r.readRouteString()).toBe('pos');
  });

  it('no inventa la base si la página no está servida bajo ella', async () => {
    const r = await cargar({ VITE_API_BASE_URL: '/frio/api', VITE_PUBLIC_BASE: '' }, '/pos');
    expect(r.routeBase()).toBe('/');
    window.__PJG_ENV = {};
    window.history.replaceState(null, '', '/');
  });
});

describe('resolveRouteString prefiere el id del vertical activo', () => {
  it('en frigorífico, "pos" resuelve a fg_pos aunque "pos" exista como id plano de farmacia', async () => {
    const r = await cargar({ VITE_API_BASE_URL: '/frigorifico/api', VITE_PUBLIC_BASE: '' }, '/frigorifico/pos');
    const uri = { pos: 'fg_pos', catalog: 'fg_products' };
    const t = { uriFor: (v) => uri[v] || v, viewFor: (id) => ({ fg_pos: 'pos', fg_products: 'catalog' }[id] || id) };
    const ids = ['pos', 'catalog', 'fg_pos', 'fg_products'];
    expect(r.resolveRouteString('pos', ids, t)).toEqual({ id: 'fg_pos', params: {} });
    expect(r.resolveRouteString('catalog/9', ids, t)).toEqual({ id: 'fg_products', params: { id: '9' } });
    // Farmacia: sin alias, todo sigue igual.
    const tf = { uriFor: (v) => v, viewFor: (v) => v };
    expect(r.resolveRouteString('pos', ids, tf)).toEqual({ id: 'pos', params: {} });
  });
});
