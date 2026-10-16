import { describe, it, expect } from 'vitest';
import { destinoLoginQwik, irALoginQwik, LOGIN_QWIK_SALTAR_KEY } from './loginQwik.js';

// Ventana falsa: lo justo que lee loginQwik.js.
function almacen(inicial = {}) {
  const m = new Map(Object.entries(inicial));
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) };
}
function ventana({ url = 'https://boticalima.pjgfactsalud.com.pe/', env = {}, ss = {}, ls = {}, online = true } = {}) {
  const u = new URL(url);
  const reemplazos = [];
  return {
    __PJG_ENV: env,
    sessionStorage: almacen(ss),
    localStorage: almacen(ls),
    navigator: { onLine: online },
    location: { pathname: u.pathname, search: u.search, hash: u.hash, replace: (d) => reemplazos.push(d) },
    reemplazos,
  };
}

describe('destinoLoginQwik', () => {
  it('sin sesión, desde la raíz, va a login sin next', () => {
    expect(destinoLoginQwik(ventana(), './')).toBe('/login');
  });

  it('conserva la ruta de retorno (path + query) en next', () => {
    const w = ventana({ url: 'https://x.pe/catalog/123?tab=lotes' });
    expect(destinoLoginQwik(w, './')).toBe('/login?next=' + encodeURIComponent('catalog/123?tab=lotes'));
  });

  it('instancia por path (/emanuelpharma/): la base sale de VITE_API_BASE_URL', () => {
    const w = ventana({ url: 'https://pjgfactsalud.com.pe/emanuelpharma/pos', env: { VITE_API_BASE_URL: '/emanuelpharma/api' } });
    expect(destinoLoginQwik(w, './')).toBe('/emanuelpharma/login?next=pos');
  });

  it('micro (hash): el login cuelga del directorio del slug y next es el hash', () => {
    const w = ventana({ url: 'https://pjgfactsalud.com.pe/micro/botica1/#sales/12', env: { VITE_MICRO_MODE: '1', VITE_PUBLIC_BASE: '/micro/' } });
    expect(destinoLoginQwik(w, '/micro/')).toBe('/micro/botica1/login?next=' + encodeURIComponent('#sales/12'));
  });

  it('con sesión (pestaña o respaldo offline) no redirige', () => {
    expect(destinoLoginQwik(ventana({ ss: { pjg_oauth_session: '{"access_token":"x"}' } }), './')).toBeNull();
    expect(destinoLoginQwik(ventana({ ls: { pjg_oauth_session_offline: '{"access_token":"x"}' } }), './')).toBeNull();
  });

  it('LOGIN_QWIK=0 es la vuelta atrás: nunca redirige', () => {
    expect(destinoLoginQwik(ventana({ env: { LOGIN_QWIK: '0' } }), './')).toBeNull();
    expect(destinoLoginQwik(ventana({ env: { LOGIN_QWIK: 0 } }), './')).toBeNull();
  });

  it('sin red se queda en la SPA (LoginView con la marca offline)', () => {
    expect(destinoLoginQwik(ventana({ online: false }), './')).toBeNull();
  });

  it('si el login Qwik devolvió el control hace poco, no insiste; pasado el plazo, sí', () => {
    const reciente = ventana({ ss: { [LOGIN_QWIK_SALTAR_KEY]: String(Date.now() - 1000) } });
    expect(destinoLoginQwik(reciente, './')).toBeNull();
    const viejo = ventana({ ss: { [LOGIN_QWIK_SALTAR_KEY]: String(Date.now() - 11 * 60 * 1000) } });
    expect(destinoLoginQwik(viejo, './')).toBe('/login');
  });

  it('nunca desde /login (la SPA sirviendo /login porque la imagen no trae Qwik): sin bucle', () => {
    expect(destinoLoginQwik(ventana({ url: 'https://x.pe/login?next=pos' }), './')).toBeNull();
    expect(destinoLoginQwik(ventana({ url: 'https://x.pe/emanuelpharma/login' }), './')).toBeNull();
  });

  it('rutas públicas sin sesión: handoff, libro de reclamaciones, consulta CPE, precios', () => {
    for (const url of [
      'https://x.pe/#sso=%7B%7D',
      'https://x.pe/#/reclamo',
      'https://x.pe/#libro-de-reclamaciones',
      'https://x.pe/#/consulta',
      'https://x.pe/consulta',
      'https://x.pe/cpe/',
      'https://x.pe/#preview-precios',
      'https://x.pe/?preview=precios',
      'https://x.pe/preview_precios',
    ]) {
      expect(destinoLoginQwik(ventana({ url }), './'), url).toBeNull();
    }
  });

  it('irALoginQwik reemplaza la URL (no apila historial) y dice si se fue', () => {
    const w = ventana({ url: 'https://x.pe/pos' });
    expect(irALoginQwik(w, './')).toBe(true);
    expect(w.reemplazos).toEqual(['/login?next=pos']);
    const conSesion = ventana({ ss: { pjg_oauth_session: '{}' } });
    expect(irALoginQwik(conSesion, './')).toBe(false);
    expect(conSesion.reemplazos).toEqual([]);
  });

  it('no puede importar nada: vite.config.js lo incrusta tal cual en index.html', async () => {
    const fs = await import('node:fs');
    const fuente = fs.readFileSync(new URL('./loginQwik.js', import.meta.url), 'utf8');
    expect(fuente).not.toMatch(/^\s*import\s/m);
    expect(fuente).not.toMatch(/<\/script/i);
  });
});
