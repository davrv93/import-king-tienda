// @vitest-environment jsdom
/**
 * Precarga offline (core/prefetchOfflineData.js) — plan de rendimiento, F3.
 *
 * Lo que se protege:
 *   1. Ninguna URL se baja dos veces: ni repetida en la lista, ni dos variantes
 *      que acaban en la MISMA entrada de caché (antes: /customers ×4 y los
 *      reportes de ventas y compras ×2).
 *   2. Una sola lista de clientes, y las vistas que pedían otra arman la suya
 *      a partir de ella cuando no hay red.
 *   3. El POS va primero y solo; el resto espera al ocio y no se baja con
 *      ahorro de datos o 2G.
 *   4. El contrato de progreso: onProgress, `pjg:offline-prefetch-done` y la
 *      reanudación tras un corte.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('../core/offlineSales.js', () => ({ isOfflineModeEnabled: () => true }));

import {
  buildOfflinePrefetchList, buildPosPrefetchList, buildRestPrefetchList,
  prefetchOfflineData, conexionLimitada, __resetOfflinePrefetchForTests,
  startOfflineDataPrefetch, PREFETCH_CONCURRENCY, PREFETCH_START_DELAY_MS,
} from '../core/prefetchOfflineData.js';
import { normalizeApiPathForCache, buildApiCacheKey } from '../core/apiCacheKey.js';
import {
  CLIENTES_PRECARGA_PATH, pedirClientesConRespaldo, primerosClientes, paginarClientesLocal,
} from '../core/clientesOffline.js';
import { reportYearRange, reportMonthRange, rutaOfflineDelMes } from '../core/reportRange.js';

const setOnline = (v) => Object.defineProperty(window.navigator, 'onLine', { configurable: true, get: () => v });

describe('lista de precarga', () => {
  it('no tiene dos URLs que caigan en la misma entrada de caché', () => {
    const lista = buildOfflinePrefetchList({ companyRuc: '20612655392' });
    const claves = lista.map(normalizeApiPathForCache);
    const repetidas = claves.filter((k, i) => claves.indexOf(k) !== i);
    expect(repetidas).toEqual([]);
  });

  it('pide UNA sola lista de clientes: la del POS', () => {
    const clientes = buildOfflinePrefetchList().filter((u) => u.startsWith('/customers'));
    expect(clientes).toEqual([CLIENTES_PRECARGA_PATH]);
    expect(CLIENTES_PRECARGA_PATH).toBe('/customers?status=activo&limit=1000');
  });

  it('pide cada reporte de ventas y de compras una vez', () => {
    const lista = buildOfflinePrefetchList();
    expect(lista.filter((u) => u.startsWith('/reports/sales?'))).toHaveLength(1);
    expect(lista.filter((u) => u.startsWith('/reports/purchases?'))).toHaveLength(1);
  });

  it('O4: los reportes de ventas se precargan del MES y solo si el rol ve Reportes', () => {
    const conRol = buildRestPrefetchList({ puedeReportes: true });
    const sinRol = buildRestPrefetchList({ puedeReportes: () => false });
    const mes = reportMonthRange();
    const anio = reportYearRange();
    const ventas = conRol.filter((u) => /^\/reports\/sales(-items)?\?/.test(u));
    expect(ventas).toHaveLength(2);
    ventas.forEach((u) => { expect(u).toContain(`date_from=${mes.from}`); expect(u).toContain(`date_to=${mes.to}`); });
    expect(conRol.join(' ')).not.toContain(`/reports/sales?date_from=${anio.from}&date_to=${anio.to}`);
    expect(sinRol.filter((u) => /^\/reports\/sales(-items)?\?/.test(u))).toEqual([]);
    expect(sinRol).toHaveLength(conRol.length - 2);
  });

  it('O4: sin red, el reporte del año cae a la copia del mes', () => {
    const anio = reportYearRange();
    const mes = reportMonthRange();
    const ruta = `/reports/sales-items?date_from=${anio.from}&date_to=${anio.to}&group_by=none`;
    expect(normalizeApiPathForCache(rutaOfflineDelMes(ruta)))
      .toBe(normalizeApiPathForCache(`/reports/sales-items?date_from=${mes.from}&date_to=${mes.to}&group_by=none`));
    expect(rutaOfflineDelMes('/reports/purchases?date_from=2026-01-01&date_to=2026-12-31')).toBe('');
    expect(rutaOfflineDelMes(`/reports/sales?date_from=${mes.from}&date_to=${mes.to}`)).toBe('');
    expect(reportMonthRange(new Date(2026, 1, 10))).toEqual({ from: '2026-02-01', to: '2026-02-28' });
  });

  it('el hub y la vista suelta del reporte comparten entrada de caché', () => {
    const { from, to } = reportYearRange();
    const hub = `/reports/sales?date_from=${from}&date_to=${to}&group_by=none&sort_by=created_at&sort_dir=desc`;
    const suelta = `/reports/sales?date_from=${from}&date_to=${to}&group_by=none&sort_by=created_at&sort_dir=desc&export_scope=filtered`;
    expect(normalizeApiPathForCache(suelta)).toBe(normalizeApiPathForCache(hub));
    // `all` SÍ cambia la respuesta (sin tope de filas): no se funde.
    expect(normalizeApiPathForCache(`${hub}&export_scope=all`)).not.toBe(normalizeApiPathForCache(hub));
    // y el cache-buster se sigue ignorando
    expect(normalizeApiPathForCache(`${suelta}&_fresh=123`)).toBe(normalizeApiPathForCache(hub));
  });

  it('pone lo esencial del POS primero', () => {
    const lista = buildOfflinePrefetchList({ companyRuc: '20612655392' });
    expect(lista.slice(0, 6)).toEqual([
      '/products?with_lots_stock=1',
      '/customers?status=activo&limit=1000',
      '/document-series?company_ruc=20612655392',
      '/cash/current',
      '/cash/monitor?own=1',
      '/sales/promotions/active',
    ]);
    const primerReporte = lista.findIndex((u) => u.startsWith('/reports/'));
    const primerDigemid = lista.findIndex((u) => u.startsWith('/digemid'));
    expect(primerReporte).toBeGreaterThan(5);
    expect(primerDigemid).toBeGreaterThan(5);
  });

  it('sin RUC pide las series sin filtro, como el POS', () => {
    expect(buildPosPrefetchList()).toContain('/document-series');
  });

  it('pasa de 37 a 32 peticiones', () => {
    expect(buildOfflinePrefetchList()).toHaveLength(32);
    expect(buildPosPrefetchList()).toHaveLength(6);
    expect(buildRestPrefetchList()).toHaveLength(26);
  });

  it('cada acceso del menú que depende de datos tiene su URL en la precarga', async () => {
    // setup.js mockea offlineAvailability; aquí hace falta el real.
    const { navOfflineDataPaths } = await vi.importActual('../core/offlineAvailability.js');
    const precargadas = new Set(buildOfflinePrefetchList().map(normalizeApiPathForCache));
    const faltan = Object.entries(navOfflineDataPaths())
      .filter(([id]) => id !== 'diagnostics')
      .filter(([, p]) => !(Array.isArray(p) ? p : [p]).some((r) => precargadas.has(normalizeApiPathForCache(r))))
      .map(([id, p]) => `${id} → ${p}`);
    expect(faltan).toEqual([]);
  });
});

describe('clave de caché', () => {
  it('lleva empresa, sucursal y usuario', () => {
    expect(buildApiCacheKey({ tenant: 'boticalima', branch: '3', userId: 7, path: '/customers?status=activo&limit=1000' }))
      .toBe('apicache:boticalima:b3:u7:/customers?limit=1000&status=activo');
    expect(buildApiCacheKey({ path: '/cash/current' })).toBe('apicache:notenant:b0:u0:/cash/current');
  });
});

describe('conexionLimitada', () => {
  it('detecta ahorro de datos y 2G', () => {
    expect(conexionLimitada({ connection: { saveData: true, effectiveType: '4g' } })).toBe(true);
    expect(conexionLimitada({ connection: { effectiveType: '2g' } })).toBe(true);
    expect(conexionLimitada({ connection: { effectiveType: 'slow-2g' } })).toBe(true);
    expect(conexionLimitada({ connection: { effectiveType: '3g' } })).toBe(false);
    expect(conexionLimitada({})).toBe(false); // Safari/Firefox: sin la API, no se limita
  });
});

describe('prefetchOfflineData', () => {
  let eventos;
  const escuchar = (e) => eventos.push({ ev: e.type, detail: e.detail });
  beforeEach(() => {
    __resetOfflinePrefetchForTests();
    setOnline(true);
    eventos = [];
    window.addEventListener('pjg:offline-prefetch-done', escuchar);
    window.addEventListener('pjg:offline-prefetch-pos-done', escuchar);
  });
  afterEach(() => {
    window.removeEventListener('pjg:offline-prefetch-done', escuchar);
    window.removeEventListener('pjg:offline-prefetch-pos-done', escuchar);
  });

  it('baja TODO el POS antes que cualquier cosa del resto, y espera al ocio', async () => {
    const orden = [];
    const apiFetch = vi.fn(async (u) => { orden.push(u); return []; });
    const idle = vi.fn(async () => { orden.push('<ocio>'); });
    await prefetchOfflineData(apiFetch, { idle, limited: () => false });
    const corte = orden.indexOf('<ocio>');
    expect(corte).toBe(6);
    expect(orden.slice(0, 6).sort()).toEqual([...buildPosPrefetchList()].sort());
    expect(orden.slice(7).sort()).toEqual([...buildRestPrefetchList()].sort());
    expect(apiFetch).toHaveBeenCalledTimes(32);
    expect(new Set(apiFetch.mock.calls.map((c) => c[0])).size).toBe(32);
    expect(eventos.map((e) => e.ev)).toEqual(['pjg:offline-prefetch-pos-done', 'pjg:offline-prefetch-done']);
    expect(eventos[1].detail).toEqual({ total: 32 });
  });

  it('informa el progreso con el contrato de siempre', async () => {
    const pasos = [];
    await prefetchOfflineData(async () => [], { idle: async () => {}, limited: () => false, onProgress: (p) => pasos.push(p) });
    expect(pasos[0]).toMatchObject({ completed: 0, total: 32, running: true });
    const fin = pasos[pasos.length - 1];
    expect(fin).toMatchObject({ completed: 32, total: 32, running: false, done: true, interrupted: false });
    const completados = pasos.slice(1, -1).map((p) => p.completed);
    expect(completados).toEqual([...completados].sort((a, b) => a - b)); // nunca retrocede
  });

  it('no vuelve a pedir lo que una vista acaba de bajar', async () => {
    const apiFetch = vi.fn(async () => []);
    const recien = new Set(['/products?with_lots_stock=1', '/cash/current']);
    await prefetchOfflineData(apiFetch, { idle: async () => {}, limited: () => false, isFresh: (u) => recien.has(u) });
    const pedidas = apiFetch.mock.calls.map((c) => c[0]);
    expect(pedidas).not.toContain('/products?with_lots_stock=1');
    expect(pedidas).not.toContain('/cash/current');
    expect(pedidas).toHaveLength(30);
    expect(eventos.at(-1)).toMatchObject({ ev: 'pjg:offline-prefetch-done', detail: { total: 32 } });
  });

  it('con ahorro de datos o 2G baja solo el POS y da la precarga por terminada', async () => {
    const apiFetch = vi.fn(async () => []);
    const idle = vi.fn(async () => {});
    const pasos = [];
    await prefetchOfflineData(apiFetch, { idle, limited: () => true, onProgress: (p) => pasos.push(p) });
    expect(apiFetch).toHaveBeenCalledTimes(6);
    expect(idle).not.toHaveBeenCalled();
    expect(eventos.at(-1)).toEqual({ ev: 'pjg:offline-prefetch-done', detail: { total: 6, skipped: 26 } });
    expect(pasos.at(-1)).toMatchObject({ completed: 6, total: 6, done: true, skipped: 26 });
    // una vez terminada no se repite en cada reconexión
    await prefetchOfflineData(apiFetch, { idle, limited: () => false });
    expect(apiFetch).toHaveBeenCalledTimes(6);
  });

  it('si se corta la red a media tanda, no da la precarga por lista y la retoma después', async () => {
    let llamadas = 0;
    const apiFetch = vi.fn(async () => {
      llamadas += 1;
      if (llamadas === 10) { setOnline(false); throw new Error('Failed to fetch'); }
      return [];
    });
    const pasos = [];
    await prefetchOfflineData(apiFetch, { idle: async () => {}, limited: () => false, onProgress: (p) => pasos.push(p) });
    expect(pasos.at(-1)).toMatchObject({ running: false, done: false, interrupted: true });
    expect(eventos.map((e) => e.ev)).toEqual(['pjg:offline-prefetch-pos-done']);

    // vuelve internet: retoma desde la tanda que faltaba (el POS ya estaba)
    setOnline(true);
    apiFetch.mockClear();
    apiFetch.mockImplementation(async () => []);
    await prefetchOfflineData(apiFetch, { idle: async () => {}, limited: () => false });
    const pedidas = apiFetch.mock.calls.map((c) => c[0]);
    expect(pedidas.some((u) => buildPosPrefetchList().includes(u))).toBe(false);
    expect(pedidas.sort()).toEqual([...buildRestPrefetchList()].sort());
    expect(eventos.at(-1)).toMatchObject({ ev: 'pjg:offline-prefetch-done', detail: { total: 32 } });
  });

  it('nunca tiene más de PREFETCH_CONCURRENCY peticiones en vuelo (php-fpm tiene 5 workers)', async () => {
    expect(PREFETCH_CONCURRENCY).toBeLessThanOrEqual(4);
    let enVuelo = 0; let pico = 0;
    const apiFetch = vi.fn(async () => {
      enVuelo += 1; pico = Math.max(pico, enVuelo);
      await new Promise((r) => setTimeout(r, 1));
      enVuelo -= 1;
      return [];
    });
    await prefetchOfflineData(apiFetch, { idle: async () => {}, limited: () => false });
    expect(apiFetch).toHaveBeenCalledTimes(32);
    expect(pico).toBe(PREFETCH_CONCURRENCY);
  });

  it('startOfflineDataPrefetch arranca a los PREFETCH_START_DELAY_MS, no antes', async () => {
    vi.useFakeTimers();
    try {
      const apiFetch = vi.fn(async () => []);
      startOfflineDataPrefetch(apiFetch, { idle: async () => {}, limited: () => false });
      expect(PREFETCH_START_DELAY_MS).toBe(300);
      await vi.advanceTimersByTimeAsync(PREFETCH_START_DELAY_MS - 1);
      expect(apiFetch).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(apiFetch).toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('no arranca sin red', async () => {
    setOnline(false);
    const apiFetch = vi.fn(async () => []);
    await prefetchOfflineData(apiFetch, { idle: async () => {} });
    expect(apiFetch).not.toHaveBeenCalled();
  });
});

describe('clientes: una lista para todas las vistas', () => {
  const lista = [
    { id: 1, customer_name: 'Zoila Pérez', customer_document: '10456789', status: 'activo', phone: '987654321', code: 'CLI-0001', created_at: '2020-01-01' },
    { id: 2, customer_name: 'Ángel Ruiz', customer_document: '', status: 'activo', email: 'angel@x.pe', code: 'CLI-0002', created_at: '2020-01-01' },
    { id: 3, customer_name: 'Beatriz Soto', customer_document: '20612655392', status: 'activo', code: 'CLI-0004', created_at: '2020-01-01' },
  ];

  it('con red usa la respuesta de la vista, sin tocar la lista del POS', async () => {
    const apiFetch = vi.fn(async () => ({ data: ['servidor'] }));
    const r = await pedirClientesConRespaldo(apiFetch, '/customers?page=1&per_page=15', () => 'local', { sinConexion: () => false });
    expect(r).toEqual({ data: ['servidor'] });
    expect(apiFetch).toHaveBeenCalledTimes(1);
  });

  it('con red, un error del servidor NO se tapa con la copia', async () => {
    const apiFetch = vi.fn(async () => { throw new Error('HTTP 500'); });
    await expect(pedirClientesConRespaldo(apiFetch, '/customers?limit=120', primerosClientes(120), { sinConexion: () => false }))
      .rejects.toThrow('HTTP 500');
    expect(apiFetch).toHaveBeenCalledTimes(1);
  });

  it('sin red y sin copia propia, deriva de la lista precargada', async () => {
    const apiFetch = vi.fn(async (u) => {
      if (u === CLIENTES_PRECARGA_PATH) return lista;
      throw new Error('Sin conexión.');
    });
    const r = await pedirClientesConRespaldo(apiFetch, '/customers?status=activo&limit=200', primerosClientes(2), { sinConexion: () => true });
    expect(r.map((c) => c.id)).toEqual([1, 2]);
  });

  it('sin red y sin lista precargada, sale el error original', async () => {
    const apiFetch = vi.fn(async () => { throw new Error('Sin conexión.'); });
    await expect(pedirClientesConRespaldo(apiFetch, '/customers?limit=120', primerosClientes(120), { sinConexion: () => true }))
      .rejects.toThrow('Sin conexión.');
  });

  it('pagina como el servidor: por nombre, con resumen y paginación', () => {
    const r = paginarClientesLocal(lista, { page: 1, perPage: 2 });
    expect(r.data.map((c) => c.customer_name)).toEqual(['Ángel Ruiz', 'Beatriz Soto']);
    expect(r.pagination).toEqual({ page: 1, per_page: 2, total: 3, last_page: 2, from: 1, to: 2 });
    expect(r.summary).toMatchObject({ total: 3, active: 3, with_doc: 2 });
    expect(paginarClientesLocal(lista, { page: 2, perPage: 2 }).data.map((c) => c.id)).toEqual([1]);
  });

  it('busca por nombre sin tildes, documento, teléfono, correo y código', () => {
    const ids = (q) => paginarClientesLocal(lista, { search: q }).data.map((c) => c.id).sort();
    expect(ids('angel')).toEqual([2]);
    expect(ids('2061265')).toEqual([3]);
    expect(ids('987654')).toEqual([1]);
    expect(ids('angel@x')).toEqual([2]);
    expect(ids('CLI-0002')).toEqual([2]);
    expect(ids('4')).toEqual([3, 1].sort()); // CLI-0004 por número, y el 4 del documento/teléfono
  });

  it('filtrar inactivos sin red da vacío (la lista del POS solo trae activos)', () => {
    expect(paginarClientesLocal(lista, { status: 'inactivo' }).data).toEqual([]);
  });
});
