// @vitest-environment jsdom
/**
 * Plan de rendimiento — ruta de arranque y offline (tareas 2.1–2.5, O3–O8).
 *
 * Lo que se protege:
 *   1. /bootstrap: con el backend VIEJO (404) cada pieza sale suelta como hoy;
 *      con el nuevo, las piezas salen de UNA respuesta, una sola vez.
 *   2. Las peticiones tempranas de index.html se consumen solo si son idénticas.
 *   3. apiFetch: tope de tiempo con copia offline (O7) y 304 sin reescribir (O5).
 *   4. Logo fuera del JSON: dataURL para el ticket, cacheado (2.4).
 *   5. Precarga de vistas por rol y mapa de vistas del build (2.2 / O8).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const mem = vi.hoisted(() => new Map());
vi.mock('../core/offlineStore.js', () => ({
  kvGet: vi.fn(async (k) => (mem.has(k) ? mem.get(k) : null)),
  kvSet: vi.fn(async (k, v) => { mem.set(k, v); }),
  kvGetMeta: vi.fn(async () => null),
  kvClear: vi.fn(async () => { mem.clear(); }),
  queuePut: vi.fn(), queueAll: vi.fn(async () => []), queueDelete: vi.fn(), queueGet: vi.fn(),
}));

import { apiFetch, getStoredAuth } from '../core/shared.jsx';
import { kvSet } from '../core/offlineStore.js';
import {
  servirDesdeBootstrap, piezaDeRuta, contratoValido, __reiniciarBootstrapParaPruebas, VENTANA_ARRANQUE_MS,
} from '../core/bootstrapArranque.js';
import { BOOTSTRAP_NO_DISPONIBLE_KEY, lanzarDatosTempranos, claveEspejoVista, vistaDeAterrizaje } from '../core/datosTempranos.js';
import { __reiniciarEtagsParaPruebas, guardarEtag } from '../core/apiEtags.js';
import {
  precargarLogoTicket, logoParaTicket, logoSrcDeEmpresa, huellaEmpresas, sesionSinImagenes, __olvidarLogosParaPruebas,
} from '../core/logoEmpresa.js';
import { archivosParaVistas } from '../core/prefetchViews.js';
import { vistasDeApp, componentesPerezosos, esVarianteMicro } from '../core/mapaVistas.js';
import { buildApiCacheKey } from '../core/apiCacheKey.js';

const TOKEN = 'tok-123';
const SESION = { access_token: TOKEN, user: { id: 7 }, company: { slug: 'jmdboticas' } };
const json = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), {
  status, headers: { 'content-type': 'application/json', ...headers },
});
const BOOT = {
  version: 1,
  me: { id: 7, name: 'Admin', branches: [] },
  companies: [{ id: 1, slug: 'jmdboticas', logoUrl: '/public/company/logo?v=abc' }],
  role_permissions: { admin: ['*'] },
  apphub_installed: { apps: [] },
  stock_riesgo_config: { pct: 100, incluir_sin_lote: true },
  test_data_status: { test_mode: false },
  app_state: {
    pjg_view: { key: 'pjg_view', value: 'dashboard', persisted: true },
    pjg_ui_density_v1: { key: 'pjg_ui_density_v1', value: null, persisted: false },
  },
  errores: {},
};
const rutasPedidas = (f) => f.mock.calls.map((c) => String(c[0]).replace(/^\/api/, ''));
let n = 0;
const espera = () => new Promise((r) => setTimeout(r, 300)); // vence la deduplicación de apiFetch (250 ms)

beforeEach(() => {
  mem.clear();
  sessionStorage.clear();
  localStorage.clear();
  sessionStorage.setItem('pjg_oauth_session', JSON.stringify(SESION));
  __reiniciarBootstrapParaPruebas();
  __reiniciarEtagsParaPruebas();
  delete window.__pjgEarly;
  n += 1;
});
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

describe('bootstrapArranque (2.3)', () => {
  it('reconoce las rutas que sustituye', () => {
    expect(piezaDeRuta('/auth/me')).toEqual({ tipo: 'pieza', nombre: 'me' });
    expect(piezaDeRuta('/app-state/pjg_pos_cash_session_selected_2061')).toEqual({ tipo: 'app_state', clave: 'pjg_pos_cash_session_selected_2061' });
    expect(piezaDeRuta('/products?with_lots_stock=1')).toBeNull();
    expect(piezaDeRuta('/companies?with_logo=1')).toBeNull();
  });

  it('valida el contrato (un index.html de la SPA o un 200 raro no cuentan)', () => {
    expect(contratoValido(BOOT)).toBe(true);
    expect(contratoValido('<!doctype html>')).toBe(false);
    expect(contratoValido({ version: 1 })).toBe(false);
  });

  it('backend viejo: 404 → null, marca «no disponible» y no vuelve a preguntar', async () => {
    const pedir = vi.fn(async () => { const e = new Error('HTTP 404'); e.status = 404; throw e; });
    expect(await servirDesdeBootstrap('/auth/me', 'a', pedir)).toBeNull();
    expect(localStorage.getItem(BOOTSTRAP_NO_DISPONIBLE_KEY)).toBeTruthy();
    __reiniciarBootstrapParaPruebas();
    expect(await servirDesdeBootstrap('/auth/me', 'a', pedir)).toBeNull();
    expect(pedir).toHaveBeenCalledTimes(1);
  });

  it('entrega cada pieza UNA vez, solo a la misma identidad y dentro de la ventana', async () => {
    const pedir = vi.fn(async () => BOOT);
    expect(await servirDesdeBootstrap('/role-permissions', 'a', pedir)).toEqual({ valor: BOOT.role_permissions });
    expect(await servirDesdeBootstrap('/role-permissions', 'a', pedir)).toBeNull(); // ya entregada
    expect(await servirDesdeBootstrap('/app-state/pjg_view', 'a', pedir)).toEqual({ valor: BOOT.app_state.pjg_view });
    // pieza ausente del bootstrap → GET suelto
    expect(await servirDesdeBootstrap('/app-state/otra_clave', 'a', pedir)).toBeNull();
    expect(pedir).toHaveBeenCalledTimes(1);
    // otra sesión / sucursal: pasada la ventana de arranque no se lanza otro
    __reiniciarBootstrapParaPruebas(Date.now() - VENTANA_ARRANQUE_MS - 1);
    expect(await servirDesdeBootstrap('/auth/me', 'b', pedir)).toBeNull();
    expect(pedir).toHaveBeenCalledTimes(1);
  });
});

describe('apiFetch + /bootstrap', () => {
  beforeEach(espera);
  it('backend viejo (404): el GET de app-state sale suelto, como hoy', async () => {
    const f = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      if (String(url).endsWith('/bootstrap')) return json({ message: 'Not Found' }, 404);
      return json({ key: 'pjg_view', value: 'cash', persisted: true });
    });
    const r = await apiFetch('/app-state/pjg_view');
    expect(r.value).toBe('cash');
    expect(rutasPedidas(f)).toEqual(['/bootstrap', '/app-state/pjg_view']);
    await espera();
    // la siguiente pieza ya no prueba /bootstrap
    f.mockClear();
    await apiFetch('/role-permissions');
    expect(rutasPedidas(f)).toEqual(['/role-permissions']);
  });

  it('backend nuevo: las piezas salen de UNA petición', async () => {
    const f = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      if (String(url).endsWith('/bootstrap')) return json(BOOT, 200, { etag: 'W/"v-1"' });
      return json({ suelto: true });
    });
    const [me, vista, perms, densidad] = await Promise.all([
      apiFetch('/auth/me'), apiFetch('/app-state/pjg_view'), apiFetch('/role-permissions'), apiFetch('/app-state/pjg_ui_density_v1'),
    ]);
    expect(me).toEqual(BOOT.me);
    expect(vista.value).toBe('dashboard');
    expect(perms).toEqual(BOOT.role_permissions);
    expect(densidad).toEqual(BOOT.app_state.pjg_ui_density_v1); // value null: la regla de siempre
    expect(rutasPedidas(f)).toEqual(['/bootstrap']);
  });

  it('consume la petición temprana de index.html si es idéntica (2.5)', async () => {
    const f = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => json({ suelto: true }));
    window.__pjgEarly = {
      '/reports/financial-dashboard': { t: Date.now(), token: TOKEN, tenant: 'jmdboticas', branch: '', sunat: '', promise: Promise.resolve(json({ temprano: n })) },
      '/reports/sales-by-year': { t: Date.now(), token: 'OTRO', tenant: 'jmdboticas', branch: '', sunat: '', promise: Promise.resolve(json({ ajeno: true })) },
    };
    expect(await apiFetch('/reports/financial-dashboard')).toEqual({ temprano: n });
    expect(f).not.toHaveBeenCalled();
    // token distinto: se ignora y se pide la suya
    expect(await apiFetch('/reports/sales-by-year')).toEqual({ suelto: true });
    expect(window.__pjgEarly).toEqual({});
  });
});

describe('apiFetch offline (O5 / O7)', () => {
  beforeEach(espera);
  const clave = (path) => buildApiCacheKey({ tenant: 'jmdboticas', userId: 7, path });

  it('O7: con red zombi, a los 8 s sirve la copia guardada', async () => {
    vi.useFakeTimers();
    mem.set(clave('/cash/current'), { status: 'open', copia: true });
    vi.spyOn(globalThis, 'fetch').mockImplementation(() => new Promise(() => {})); // nunca contesta
    const p = apiFetch('/cash/current');
    await vi.advanceTimersByTimeAsync(7900);
    let listo = false; p.then(() => { listo = true; });
    await vi.advanceTimersByTimeAsync(10);
    expect(listo).toBe(false);
    await vi.advanceTimersByTimeAsync(200);
    await expect(p).resolves.toEqual({ status: 'open', copia: true });
  });

  it('O7: sin copia guardada no hay tope (se espera a la red)', async () => {
    vi.useFakeTimers();
    let contestar;
    vi.spyOn(globalThis, 'fetch').mockImplementation(() => new Promise((r) => { contestar = r; }));
    const p = apiFetch('/sales/promotions/active');
    await vi.advanceTimersByTimeAsync(9000);
    contestar(json([{ id: 1 }]));
    await expect(p).resolves.toEqual([{ id: 1 }]);
  });

  it('O5: con ETag guardado manda If-None-Match y un 304 sirve la copia sin reescribirla', async () => {
    mem.set(clave('/products?with_lots_stock=1'), [{ id: 9 }]);
    guardarEtag(clave('/products?with_lots_stock=1'), 'W/"p1"');
    const f = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(null, { status: 304 }));
    kvSet.mockClear();
    expect(await apiFetch('/products?with_lots_stock=1')).toEqual([{ id: 9 }]);
    expect(f.mock.calls[0][1].headers['If-None-Match']).toBe('W/"p1"');
    expect(kvSet).not.toHaveBeenCalledWith(clave('/products?with_lots_stock=1'), expect.anything());
  });

  it('O4: sin red, el reporte del año cae a la copia del mes', async () => {
    const y = new Date().getFullYear();
    const m = String(new Date().getMonth() + 1).padStart(2, '0');
    const ultimo = new Date(y, Number(m), 0).getDate();
    mem.set(clave(`/reports/sales-items?date_from=${y}-${m}-01&date_to=${y}-${m}-${ultimo}&group_by=none`), { rows: ['mes'] });
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => { throw new TypeError('Failed to fetch'); });
    expect(await apiFetch(`/reports/sales-items?date_from=${y}-01-01&date_to=${y}-12-31&group_by=none`)).toEqual({ rows: ['mes'] });
  });
});

describe('sesión sin base64 (2.4)', () => {
  it('getStoredAuth limpia el logo de una sesión vieja y la reescribe', () => {
    const vieja = { ...SESION, company: { ...SESION.company, logoData: `data:image/png;base64,${'A'.repeat(60000)}` } };
    sessionStorage.setItem('pjg_oauth_session', JSON.stringify(vieja));
    const a = getStoredAuth();
    expect(a.company.logoData).toBeUndefined();
    expect(a.company.slug).toBe('jmdboticas');
    expect(sessionStorage.getItem('pjg_oauth_session').length).toBeLessThan(500);
    expect(sesionSinImagenes({ company: { loginBgImage: 'x', ruc: '1' } })).toEqual({ company: { ruc: '1' } });
  });
});

describe('logo para el ticket (2.4)', () => {
  beforeEach(() => __olvidarLogosParaPruebas());
  const empresa = { slug: 'jmdboticas', logoUrl: '/public/company/logo?v=abc' };

  it('acepta las dos formas: base64 viejo o logoUrl nuevo', () => {
    expect(logoSrcDeEmpresa({ logoData: 'data:image/png;base64,AA' })).toBe('data:image/png;base64,AA');
    expect(logoSrcDeEmpresa(empresa)).toBe('/api/public/company/logo?v=abc');
    expect(logoSrcDeEmpresa({})).toBe('');
  });

  it('baja el logo una vez, lo convierte en dataURL y lo guarda (memoria + IndexedDB)', async () => {
    const pedir = vi.fn(async () => new Response(new Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' }), { headers: { 'content-type': 'image/png' } }));
    const guardado = new Map();
    const deps = { fetch: pedir, kvGet: async (k) => guardado.get(k) ?? null, kvSet: async (k, v) => { guardado.set(k, v); } };
    const d1 = await precargarLogoTicket(empresa, deps);
    expect(d1).toMatch(/^data:image\/png;base64,/);
    expect(pedir).toHaveBeenCalledWith('/api/public/company/logo?v=abc', { headers: { 'X-Tenant-Slug': 'jmdboticas' } });
    expect(guardado.get('logo:/api/public/company/logo?v=abc')).toBe(d1);
    expect(logoParaTicket(empresa)).toBe(d1); // síncrono, para el HTML del ticket
    // otra pestaña / recarga sin red: sale de IndexedDB, sin pedir nada
    __olvidarLogosParaPruebas();
    const sinRed = vi.fn(async () => { throw new TypeError('Failed to fetch'); });
    expect(await precargarLogoTicket(empresa, { ...deps, fetch: sinRed })).toBe(d1);
    expect(sinRed).not.toHaveBeenCalled();
  });

  it('la huella de empresas ignora imágenes y trata "" como null (sin PUT en cada arranque)', () => {
    const api = [{ id: 1, direccion: '', email: '', logoData: 'data:…', logoUrl: '/x?v=1' }];
    const copia = [{ id: 1, direccion: null, email: null }];
    expect(huellaEmpresas(api)).toBe(huellaEmpresas(copia));
    expect(huellaEmpresas([{ id: 1, direccion: 'Av. 1' }])).not.toBe(huellaEmpresas(copia));
  });
});

describe('datos tempranos de index.html (2.5)', () => {
  const ventana = (extra = {}) => {
    const fetch = vi.fn(() => Promise.resolve(json({})));
    return {
      fetch, navigator: { onLine: true }, location: { pathname: '/farmaconfianza/', hash: '' },
      sessionStorage, localStorage, __PJG_ENV: {}, ...extra,
    };
  };

  it('sin sesión o con token vencido no pide nada', () => {
    sessionStorage.clear();
    const w = ventana();
    expect(lanzarDatosTempranos(w, '/farmaconfianza/', '/farmaconfianza/api')).toEqual([]);
    sessionStorage.setItem('pjg_oauth_session', JSON.stringify({ ...SESION, expiresAt: Date.now() - 1 }));
    expect(lanzarDatosTempranos(w, '/farmaconfianza/', '/farmaconfianza/api')).toEqual([]);
    expect(w.fetch).not.toHaveBeenCalled();
  });

  it('pide /bootstrap con las mismas cabeceras que apiFetch, y el tablero si se aterriza en él', () => {
    localStorage.setItem('pjg_branch_id', '3');
    localStorage.setItem(claveEspejoVista(SESION), 'dashboard');
    const w = ventana();
    expect(lanzarDatosTempranos(w, '/farmaconfianza/', '/farmaconfianza/api')).toEqual(['/bootstrap', '/reports/financial-dashboard']);
    expect(w.fetch).toHaveBeenCalledWith('/farmaconfianza/api/bootstrap', {
      headers: { Accept: 'application/json', Authorization: `Bearer ${TOKEN}`, 'X-Tenant-Slug': 'jmdboticas', 'X-Branch-Id': '3' },
    });
    expect(w.__pjgEarly['/bootstrap']).toMatchObject({ token: TOKEN, tenant: 'jmdboticas', branch: '3' });
  });

  it('URL con vista manda sobre el espejo; bootstrap marcado como no disponible no se pide', () => {
    localStorage.setItem(claveEspejoVista(SESION), 'dashboard');
    localStorage.setItem(BOOTSTRAP_NO_DISPONIBLE_KEY, String(Date.now()));
    const w = ventana({ location: { pathname: '/farmaconfianza/pos', hash: '' } });
    expect(vistaDeAterrizaje(w, '/farmaconfianza/', SESION)).toBe('pos');
    expect(lanzarDatosTempranos(w, '/farmaconfianza/', '/farmaconfianza/api')).toEqual([]);
  });
});

describe('precarga de vistas por rol (2.2 / O8)', () => {
  const mapa = {
    entry: ['assets/index.js', 'assets/vendor.js', 'assets/index.css'],
    nucleo: ['assets/impresion.js', 'assets/digemidIfaCatalog.json'],
    vistas: {
      pos: ['assets/POSView.js', 'assets/impresion.js'],
      dashboard: ['assets/DashboardView.js'],
      innomax_dashboard: ['assets/InnomaxDashboardView.js'],
      '@PURCHASE_VIEW_TABS': ['assets/PurchasesView.js'],
      reports: ['assets/ReportsView.js', 'assets/index.js'],
    },
    tabs: { '@PURCHASE_VIEW_TABS': ['purchases', 'purchase_providers'] },
  };

  it('un cajero baja solo sus vistas (y el núcleo), nunca las de otro rubro ni la entrada', () => {
    const cajero = archivosParaVistas(mapa, ['dashboard', 'pos']);
    expect(cajero.sort()).toEqual(['assets/DashboardView.js', 'assets/POSView.js', 'assets/digemidIfaCatalog.json', 'assets/impresion.js']);
    expect(cajero).not.toContain('assets/InnomaxDashboardView.js');
    expect(archivosParaVistas(mapa, ['reports'])).not.toContain('assets/index.js');
    expect(archivosParaVistas(mapa, ['purchase_providers'])).toContain('assets/PurchasesView.js');
    expect(archivosParaVistas(null, ['pos'])).toEqual([]);
  });

  it('lee de App.jsx qué componente perezoso monta cada vista', () => {
    const app = `
      const cargarDashboard = () => import('./views/DashboardView.jsx');
      const DashboardView = lazy(cargarDashboard);
      const POSView = lazyNamed(() => import("./views/POSView.jsx"), "POSView");
      const MicroPosView = lazyNamed(
        () => import("./views/MicroPosView.jsx"),
        "MicroPosView",
      );
      const PurchasesView = lazyNamed(() => import("./views/PurchasesView.jsx"), "PurchasesView");
      const MarketPurchasesView = lazyNamed(() => import('./views/MarketPurchasesView.jsx'), 'MarketPurchasesView');
      function App() {
        const content =
          vistaPendiente ? (<section />) :
          logicalView === 'dashboard' ? (<DashboardView />) :
          logicalView === "pos" ? (MICRO_MODE ? <MicroPosView /> : <POSView />)
          : PURCHASE_VIEW_TABS[safeView] ? (<PurchasesView />)
          : (logicalView === 'market_purchases' || logicalView === 'payables') ? (<MarketPurchasesView />)
          : null;
        const otra = logicalView === 'pos' && <POSView />;
      }`;
    expect(componentesPerezosos(app).DashboardView).toBe('src/views/DashboardView.jsx');
    const v = vistasDeApp(app, { excluir: esVarianteMicro });
    expect(v.dashboard).toEqual(['src/views/DashboardView.jsx']);
    expect(v.pos).toEqual(['src/views/POSView.jsx']);
    expect(v['@PURCHASE_VIEW_TABS']).toEqual(['src/views/PurchasesView.jsx']);
    expect(v.market_purchases).toEqual(['src/views/MarketPurchasesView.jsx']);
    expect(v.payables).toEqual(['src/views/MarketPurchasesView.jsx']);
  });
});
