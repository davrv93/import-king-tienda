/**
 * core/router.js — traducción ruta ↔ vista + params (independiente del modo
 * path/hash) y escritura de la URL en modo hash (el jsdom de los tests fija
 * PJG_ROUTER_MODE=hash en setup.js).
 */
// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { buildRoute, splitRoute, resolveRouteString, routeStringFor, routerMode, readRouteString, writeRouteString } from '../core/router.js';

const IDS = ['catalog', 'cash', 'users_roles', 'sales', 'fg_creditos', 'fg_credito_cliente'];
const T = {
  matchPath: (p) => (p === '/creditos' ? { view: 'creditos_hub', params: {} }
    : /^\/creditos\/cliente\/(\d+)$/.test(p) ? { view: 'credito_cliente_detalle', params: { id: p.split('/').pop() } } : null),
  uriFor: (v) => ({ creditos_hub: 'fg_creditos', credito_cliente_detalle: 'fg_credito_cliente' })[v] || v,
  viewFor: (id) => ({ fg_creditos: 'creditos_hub', fg_credito_cliente: 'credito_cliente_detalle' })[id] || id,
  pathFor: (v) => ({ creditos_hub: '/creditos', credito_cliente_detalle: '/creditos/cliente/:id' })[v] || null,
};

describe('buildRoute / splitRoute', () => {
  it('id → segmentos y query', () => {
    expect(buildRoute('catalog')).toBe('catalog');
    expect(buildRoute('catalog', { id: 123 })).toBe('catalog/123');
    expect(buildRoute('sales', { id: 7, subId: 'pagos' })).toBe('sales/7/pagos');
    expect(buildRoute('sales', { group_by: 'cashier', date_from: '2026-09-01' })).toBe('sales?group_by=cashier&date_from=2026-09-01');
    expect(buildRoute('catalog', { id: '', group_by: '' })).toBe('catalog');
  });
  it('splitRoute separa base y query', () => {
    expect(splitRoute('sales/7?tab=x')).toEqual({ base: 'sales/7', params: { tab: 'x' } });
    expect(splitRoute('#catalog')).toEqual({ base: 'catalog', params: {} });
  });
});

describe('resolveRouteString', () => {
  it('id plano', () => {
    expect(resolveRouteString('catalog', IDS, T)).toEqual({ id: 'catalog', params: {} });
    expect(resolveRouteString('/catalog', IDS, T)).toEqual({ id: 'catalog', params: {} });
  });
  it('segmentos vista/:id/:subId', () => {
    expect(resolveRouteString('catalog/123', IDS, T)).toEqual({ id: 'catalog', params: { id: '123' } });
    expect(resolveRouteString('cash/historial', IDS, T)).toEqual({ id: 'cash', params: { id: 'historial' } });
    expect(resolveRouteString('sales/7/pagos', IDS, T)).toEqual({ id: 'sales', params: { id: '7', subId: 'pagos' } });
  });
  it('paths jerárquicos con y sin barra inicial', () => {
    expect(resolveRouteString('/creditos', IDS, T)).toEqual({ id: 'fg_creditos', params: {} });
    expect(resolveRouteString('creditos/cliente/2', IDS, T)).toEqual({ id: 'fg_credito_cliente', params: { id: '2' } });
  });
  it('alias lógico → id plano', () => {
    expect(resolveRouteString('creditos_hub', IDS, T)).toEqual({ id: 'fg_creditos', params: {} });
  });
  it('desconocida → null', () => {
    expect(resolveRouteString('no_existe', IDS, T)).toBeNull();
    expect(resolveRouteString('no_existe/1', IDS, T)).toBeNull();
    expect(resolveRouteString('', IDS, T)).toBeNull();
  });
});

describe('routeStringFor', () => {
  it('usa el path del vertical y manda el resto como query', () => {
    expect(routeStringFor('fg_credito_cliente', { id: 7, desde: '2026-01-01' }, T)).toBe('/creditos/cliente/7?desde=2026-01-01');
    expect(routeStringFor('fg_creditos', null, T)).toBe('/creditos');
  });
  it('sin path → buildRoute', () => {
    expect(routeStringFor('catalog', { id: 5 }, T)).toBe('catalog/5');
  });
});

describe('modo hash (tests)', () => {
  it('lee y escribe el hash', () => {
    expect(routerMode()).toBe('hash');
    writeRouteString('catalog/9?x=1');
    expect(window.location.hash).toBe('#catalog/9?x=1');
    expect(readRouteString()).toBe('catalog/9?x=1');
    writeRouteString('', { replace: true });
  });
});
