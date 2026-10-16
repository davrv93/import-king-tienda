// @vitest-environment jsdom
/**
 * Puerta `pjg:vista-lista` (core/vistaLista.js) y su uso en la precarga
 * offline: con HTTP/2 en el borde, el trabajo en segundo plano salía a la vez
 * que los datos del tablero. Lo que se protege:
 *   1. nada encolado corre antes de que la vista de aterrizaje avise;
 *   2. solo abre la vista de aterrizaje (el POS no abre si se entró al tablero);
 *   3. otras vistas abren solas a los 4 s; tablero/POS tienen tope de 12 s;
 *   4. la precarga offline espera a la puerta y, aun así, termina y emite
 *      `pjg:offline-prefetch-done`.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('../core/offlineSales.js', () => ({ isOfflineModeEnabled: () => true }));

import {
  fijarVistaDeAterrizaje, marcarVistaLista, trasVistaLista, esperarVistaLista, vistaListaAbierta,
  __reiniciarVistaLista, EVENTO_VISTA_LISTA, TOPE_OTRA_VISTA_MS, TOPE_VISTA_QUE_AVISA_MS, RESPIRO_MS,
} from '../core/vistaLista.js';
import { prefetchOfflineData, __resetOfflinePrefetchForTests, buildPosPrefetchList } from '../core/prefetchOfflineData.js';

const pasar = async (ms) => { await vi.advanceTimersByTimeAsync(ms); };

describe('puerta de la vista de aterrizaje', () => {
  beforeEach(() => { vi.useFakeTimers(); __reiniciarVistaLista(); });
  afterEach(() => { vi.useRealTimers(); __reiniciarVistaLista(); });

  it('no corre lo encolado hasta que la vista de aterrizaje avisa', async () => {
    const fn = vi.fn();
    const evento = vi.fn();
    window.addEventListener(EVENTO_VISTA_LISTA, evento);
    fijarVistaDeAterrizaje('dashboard');
    trasVistaLista(fn);
    await pasar(5000);
    expect(fn).not.toHaveBeenCalled();
    marcarVistaLista('pos'); // no es la de aterrizaje
    await pasar(RESPIRO_MS + 200);
    expect(fn).not.toHaveBeenCalled();
    marcarVistaLista('dashboard');
    expect(vistaListaAbierta()).toBe(true);
    expect(evento).toHaveBeenCalledTimes(1);
    await pasar(RESPIRO_MS + 200);
    expect(fn).toHaveBeenCalledTimes(1);
    window.removeEventListener(EVENTO_VISTA_LISTA, evento);
  });

  it('una vista que no avisa abre sola a los 4 s', async () => {
    const fn = vi.fn();
    fijarVistaDeAterrizaje('customers');
    trasVistaLista(fn);
    await pasar(TOPE_OTRA_VISTA_MS - 100);
    expect(fn).not.toHaveBeenCalled();
    await pasar(RESPIRO_MS + 300);
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('el tablero tiene tope de 12 s si sus datos no llegan', async () => {
    const fn = vi.fn();
    fijarVistaDeAterrizaje('dashboard');
    trasVistaLista(fn);
    await pasar(TOPE_VISTA_QUE_AVISA_MS - 100);
    expect(fn).not.toHaveBeenCalled();
    await pasar(RESPIRO_MS + 300);
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('lo que se encola después de abrir corre igual', async () => {
    marcarVistaLista('pos');
    await pasar(RESPIRO_MS + 200);
    const fn = vi.fn();
    trasVistaLista(fn);
    await pasar(200);
    expect(fn).toHaveBeenCalledTimes(1);
    const p = esperarVistaLista();
    await pasar(200);
    await expect(p).resolves.toBeUndefined();
  });
});

describe('precarga offline detrás de la puerta', () => {
  beforeEach(() => { vi.useFakeTimers(); __reiniciarVistaLista(); __resetOfflinePrefetchForTests(); });
  afterEach(() => { vi.useRealTimers(); __reiniciarVistaLista(); });

  it('no pide nada hasta la puerta y luego termina con pjg:offline-prefetch-done', async () => {
    const apiFetch = vi.fn(() => Promise.resolve({}));
    const hecho = vi.fn();
    window.addEventListener('pjg:offline-prefetch-done', hecho);
    fijarVistaDeAterrizaje('dashboard');
    const p = prefetchOfflineData(apiFetch, {
      idle: () => Promise.resolve(), limited: () => false,
      esperarPos: esperarVistaLista, esperarResto: esperarVistaLista,
    });
    await pasar(3000);
    expect(apiFetch).not.toHaveBeenCalled();
    marcarVistaLista('dashboard');
    await pasar(RESPIRO_MS + 500);
    await p;
    expect(apiFetch.mock.calls.length).toBeGreaterThan(buildPosPrefetchList().length);
    // prioridad baja en cada GET de la precarga
    apiFetch.mock.calls.forEach((c) => expect(c[1]).toEqual({ priority: 'low' }));
    expect(hecho).toHaveBeenCalledTimes(1);
    window.removeEventListener('pjg:offline-prefetch-done', hecho);
  });

  it('aterrizando en el POS, su tanda sale sin esperar y el resto sí espera', async () => {
    const apiFetch = vi.fn(() => Promise.resolve({}));
    fijarVistaDeAterrizaje('pos');
    const p = prefetchOfflineData(apiFetch, {
      idle: () => Promise.resolve(), limited: () => false,
      esperarPos: () => null, esperarResto: esperarVistaLista,
    });
    await pasar(1000);
    expect(apiFetch.mock.calls.length).toBe(buildPosPrefetchList().length);
    marcarVistaLista('pos');
    await pasar(RESPIRO_MS + 500);
    await p;
    expect(apiFetch.mock.calls.length).toBeGreaterThan(buildPosPrefetchList().length);
  });
});
