import { defineConfig, loadEnv, transformWithEsbuild } from 'vite';
import react from '@vitejs/plugin-react';
import fs from 'node:fs';
import { vistasDeApp, esVarianteMicro } from './src/core/mapaVistas.js';

// ── Login Qwik: redirección ANTES de bajar el bundle ─────────────────────────
// Incrusta src/core/loginQwik.js en index.html (justo después de env.js, que
// trae LOGIN_QWIK): sin sesión, el navegador salta a `<base>login` sin
// descargar los ~300 KB de la SPA. Es el MISMO archivo que usa App.jsx, sin
// sus `export`. Sólo en `vite build`: en `vite dev` no hay login Qwik y se
// queda LoginView de siempre.
//
// Las etiquetas de entrada que inyecta Vite (módulo, modulepreload, hoja de
// estilos) se sacan del HTML y se escriben con document.write SÓLO si no hubo
// redirección. Con ellas en el HTML, el escáner de precarga de Chrome pedía el
// bundle entero (≈250 KB) antes de que el script decidiera irse al login, y
// esas descargas ocupaban 3 de las 6 conexiones HTTP/1.1 del borde mientras el
// login intentaba cargar. document.write las deja como si estuvieran escritas
// en el HTML (la hoja bloquea el pintado y el módulo es diferido, igual que
// antes): para quien ya tiene sesión, el arranque no cambia.
function loginQwikEnIndex() {
  let base = '/';
  let esBuild = false;
  return {
    name: 'pjg-login-qwik',
    configResolved(c) { base = c.base; esBuild = c.command === 'build'; },
    transformIndexHtml: {
      order: 'post',
      async handler(html) {
        const marca = '<!--pjg:login-qwik-->';
        if (!html.includes(marca)) return html;
        if (!esBuild) return html.replace(marca, '');
        const fuente = fs.readFileSync(new URL('./src/core/loginQwik.js', import.meta.url), 'utf8')
          .replace(/^export\s+/gm, '');
        const envuelto = `(function(){${fuente}\ntry{window.__pjgLoginQwik=irALoginQwik(window,${JSON.stringify(base)});}catch(e){}})();`;
        const js = (await transformWithEsbuild(envuelto, 'loginQwik.js', { minify: true, legalComments: 'none' })).code.trim();
        if (/<\/script/i.test(js)) throw new Error('loginQwik.js no puede contener </script>');

        const entrada = [];
        const sinEntrada = html.replace(
          /\s*(<script type="module" crossorigin src="[^"]+"><\/script>|<link rel="(?:modulepreload|stylesheet)" crossorigin href="[^"]+">)/g,
          (m, etiqueta) => { entrada.push(etiqueta); return ''; },
        );
        if (!entrada.some((e) => e.startsWith('<script type="module"'))) {
          throw new Error('pjg-login-qwik: no encontré el <script type="module"> de entrada de Vite');
        }
        // Cadena con comillas SIMPLES: dentro quedan los atributos tal cual
        // (src="./assets/index-…"), que es lo que buscan el despliegue manual
        // y el precalentado del login Qwik.
        const literal = "'" + entrada.join('').replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/<\//g, '<\\/') + "'";
        const escribir = `<script>if(!window.__pjgLoginQwik)document.write(${literal})</script>`;
        return sinEntrada.replace(marca, `<script>${js}</script>\n    ${escribir}`);
      },
    },
  };
}

// ── Datos tempranos (plan de rendimiento 2.5) ───────────────────────────────
// Incrusta src/core/datosTempranos.js en index.html, después del script del
// login Qwik: con sesión guardada, `GET /bootstrap` (y el tablero si se aterriza
// en él) salen mientras el navegador todavía baja el bundle. apiFetch consume
// esas promesas (window.__pjgEarly). Mismo patrón que `pjg-login-qwik`.
function datosTempranosEnIndex(apiHorneada) {
  let base = '/';
  let esBuild = false;
  return {
    name: 'pjg-datos-tempranos',
    configResolved(c) { base = c.base; esBuild = c.command === 'build'; },
    transformIndexHtml: {
      order: 'post',
      async handler(html) {
        const marca = '<!--pjg:datos-tempranos-->';
        if (!html.includes(marca)) return html;
        if (!esBuild) return html.replace(marca, '');
        const fuente = fs.readFileSync(new URL('./src/core/datosTempranos.js', import.meta.url), 'utf8')
          .replace(/^export\s+/gm, '');
        const envuelto = `(function(){${fuente}\nlanzarDatosTempranos(window,${JSON.stringify(base)},${JSON.stringify(apiHorneada || '')});})();`;
        const js = (await transformWithEsbuild(envuelto, 'datosTempranos.js', { minify: true, legalComments: 'none' })).code.trim();
        if (/<\/script/i.test(js)) throw new Error('datosTempranos.js no puede contener </script>');
        return html.replace(marca, `<script>${js}</script>`);
      },
    },
  };
}

// ── Defaults del contrato de accesos, sin el contrato entero ─────────────────
// core/permissions.js (entrada) solo lee `defaults` de
// src/config/catalogo.contrato.json, pero la pantalla de Accesos importa el
// JSON entero: siendo UN módulo que la entrada importa, viajaban los 34 kB en
// index-*.js. Este módulo virtual sirve solo esa clave (4,6 kB) y el JSON
// completo se queda en el chunk de Accesos. Mismo archivo, misma verdad.
function contratoDefaults() {
  const ID = 'virtual:contrato-accesos-defaults';
  const archivo = new URL('./src/config/catalogo.contrato.json', import.meta.url);
  return {
    name: 'pjg-contrato-defaults',
    resolveId(id) { return id === ID ? `\0${ID}` : null; },
    load(id) {
      if (id !== `\0${ID}`) return null;
      this.addWatchFile?.(archivo.pathname);
      const { defaults } = JSON.parse(fs.readFileSync(archivo, 'utf8'));
      return `export const defaults = ${JSON.stringify(defaults)};\nexport default defaults;\n`;
    },
  };
}

// ── Mapa de assets para la precarga por rol y el service worker (2.2 / O1 / O8)
// Escribe dist/pjg-assets.json:
//   · entry:  lo que index.html ya carga (JS de entrada, sus imports, su CSS);
//   · nucleo: lo perezoso que cualquier pantalla puede necesitar sin red
//             (impresión, overlays, guía DIGEMID, formatos, chatbot, tablero,
//             catálogo IFA de DIGEMID…): los import() dinámicos de la entrada
//             que no son vistas, más los assets de datos que piden;
//   · vistas: id de vista → archivos de su chunk (JS + imports estáticos + CSS),
//             leído de la cadena de render de App.jsx (src/core/mapaVistas.js);
//   · tabs:   pestañas que monta una vista contenedora (Compras, Personal…).
// Lo usan core/prefetchViews.js (precarga sin ejecutar) y public/sw.js
// (precache del shell al instalarse). Sin él (vite dev) no se precarga nada.
function mapaDeVistas() {
  let base = '/';
  let root = process.cwd();
  return {
    name: 'pjg-mapa-vistas',
    apply: 'build',
    configResolved(c) { base = c.base; root = c.root; },
    async generateBundle(_opts, bundle) {
      const rel = (id) => String(id || '').replace(/\\/g, '/').replace(`${root.replace(/\\/g, '/')}/`, '');
      const chunks = Object.values(bundle).filter((c) => c.type === 'chunk');
      const porModulo = new Map();
      for (const c of chunks) if (c.facadeModuleId) porModulo.set(rel(c.facadeModuleId), c);
      const cerrar = (c, acc = new Set()) => {
        if (!c || acc.has(c.fileName)) return acc;
        acc.add(c.fileName);
        for (const css of c.viteMetadata?.importedCss || []) acc.add(css);
        for (const a of c.viteMetadata?.importedAssets || []) if (/\.json$/.test(a)) acc.add(a);
        for (const imp of c.imports || []) cerrar(bundle[imp], acc);
        return acc;
      };
      const entrada = chunks.find((c) => c.isEntry);
      if (!entrada) return;
      const entry = [...cerrar(entrada)];
      const enEntrada = new Set(entry);

      const appSrc = fs.readFileSync(`${root}/src/App.jsx`, 'utf8');
      const porVista = vistasDeApp(appSrc, { excluir: esVarianteMicro });
      const vistas = {};
      for (const [id, mods] of Object.entries(porVista)) {
        const archivos = new Set();
        for (const m of mods) for (const f of cerrar(porModulo.get(m))) if (!enEntrada.has(f)) archivos.add(f);
        if (archivos.size) vistas[id] = [...archivos];
      }

      // Núcleo perezoso: import() dinámicos de la entrada que no son vistas de
      // ruta (o que, siéndolo, se piden siempre: el tablero), sin variantes de
      // otros rubros ni datos enormes que solo usa una pantalla concreta.
      const nucleo = new Set();
      for (const id of entrada.dynamicImports || []) {
        const c = bundle[id];
        if (!c || c.type !== 'chunk') continue;
        const mod = rel(c.facadeModuleId);
        // Vista de ruta: por su módulo o por el nombre del chunk (un chunk que
        // agrupa varios módulos puede no tener la vista como fachada).
        const esVista = (/^src\/views\//.test(mod) || fs.existsSync(`${root}/src/views/${c.name}.jsx`))
          && !/DashboardView/.test(mod || c.name);
        if (esVista || esVarianteMicro(mod) || /Kipu|semanticDispatcherData|Innomax|Frigo|Market/.test(mod)) continue;
        for (const f of cerrar(c)) if (!enEntrada.has(f)) nucleo.add(f);
      }
      // Assets de datos que las vistas piden con fetch (catálogo IFA de DIGEMID).
      for (const a of Object.values(bundle)) {
        if (a.type === 'asset' && /digemidIfaCatalog[^/]*\.json$/.test(a.fileName)) nucleo.add(a.fileName);
      }

      // Pestañas de vistas contenedoras: id de pestaña → grupo.
      const tabs = {};
      for (const k of Object.keys(vistas)) {
        if (!k.startsWith('@')) continue;
        const nombre = k.slice(1);
        const m = new RegExp(`(?:export\\s+)?const\\s+${nombre}\\s*=\\s*\\{([\\s\\S]*?)\\n\\};`).exec(
          fs.readFileSync(`${root}/src/config/navigation.js`, 'utf8'),
        );
        if (m) tabs[k] = [...m[1].matchAll(/^\s*['"]?(\w+)['"]?\s*:/gm)].map((x) => x[1]);
      }

      this.emitFile({
        type: 'asset',
        fileName: 'pjg-assets.json',
        source: JSON.stringify({ version: 1, base, entry, nucleo: [...nucleo], vistas, tabs }),
      });
    },
  };
}

export default defineConfig(async ({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');

  // ── Purga de CSS: en TODOS los builds ─────────────────────────────────────
  // `styles.css` es una hoja global de 24k líneas que se servía entera en cada
  // carga, en las nueve instancias. La purga estaba escrita y probada pero solo
  // se activaba en micro.
  //
  // Extenderla al build completo es seguro porque la configuración
  // (`purgecss.micro.js`) ya escanea TODO el árbol de fuentes, no solo el de
  // micro: la lista de clases usadas es la misma en ambos builds, así que lo
  // que se elimina es exactamente lo que no aparece en ningún fichero.
  //
  // Para volver atrás sin tocar código: PJG_SIN_PURGA=1 en el entorno del
  // build deja la cadena de PostCSS como estaba.
  const sinPurga =
    (env.PJG_SIN_PURGA || process.env.PJG_SIN_PURGA) === '1';
  let cssConfig;
  if (!sinPurga) {
    const [{ default: purgecss }, { microPurgeOptions }] = await Promise.all([
      import('@fullhuman/postcss-purgecss'),
      import('./purgecss.micro.js'),
    ]);
    cssConfig = { postcss: { plugins: [purgecss(microPurgeOptions)] } };
  }

  const oauthClientId =
    env.VITE_OAUTH_CLIENT_ID ||
    process.env.VITE_OAUTH_CLIENT_ID ||
    'pjg-local-client';
  const oauthClientSecret =
    env.VITE_OAUTH_CLIENT_SECRET ||
    process.env.VITE_OAUTH_CLIENT_SECRET ||
    'pjg-local-secret';
  // La clave de superadmin YA NO se hornea en el bundle (auditoría 13-09-2026).
  // Se servía en /env.js a cualquier visitante y abría toda la API de
  // superadmin. Ahora la teclea el operador y vive en sessionStorage.

  // En producción el borde fija X-Tenant-Slug por subdominio/ruta. El dev
  // server tiene que hacer lo mismo o la pantalla de login no sabe a qué
  // empresa apuntar («Sin empresa vinculada»). Override: VITE_TENANT_SLUG.
  const tenantSlug = env.VITE_TENANT_SLUG || process.env.VITE_TENANT_SLUG || 'boticalima';

  return {
    plugins: [
      react(),
      loginQwikEnIndex(),
      datosTempranosEnIndex(env.VITE_API_BASE_URL || process.env.VITE_API_BASE_URL || ''),
      mapaDeVistas(),
      contratoDefaults(),
    ],
    ...(cssConfig ? { css: cssConfig } : {}),
    define: {
      'import.meta.env.VITE_OAUTH_CLIENT_ID': JSON.stringify(oauthClientId),
      'import.meta.env.VITE_OAUTH_CLIENT_SECRET': JSON.stringify(oauthClientSecret),
      'import.meta.env.VITE_API_BASE_URL': JSON.stringify(
        env.VITE_API_BASE_URL || process.env.VITE_API_BASE_URL || ''
      ),
      'import.meta.env.VITE_SUPERADMIN_URL': JSON.stringify(
        env.VITE_SUPERADMIN_URL || process.env.VITE_SUPERADMIN_URL || '/superadmin/'
      ),
    },
    server: {
      proxy: {
        '/api': {
          target: process.env.VITE_PROXY_API || 'http://127.0.0.1:8000',
          changeOrigin: true,
          headers: { 'X-Tenant-Slug': tenantSlug },
        },
      },
    },
    test: {
      globals: true,
      env: {
        VITE_BUSINESS_MODE: 'frigorifico',
      },
      // Solo los unitarios de src. Los specs de navegador de e2e/ son
      // Puppeteer/Playwright (los corre frontend/qa/runner.mjs), no vitest.
      include: ['src/**/*.{test,spec}.{js,jsx}'],
      setupFiles: ['./src/__tests__/setup.js'],
    },
    build: {
      // Minificación con esbuild: 5-20× más rápida que terser en este bundle
      // (el terser con passes:2 + mangle toplevel era el 60-70% del tiempo de
      // build). esbuild también minifica y manglea nombres locales; se pierde
      // el mangle "toplevel" de terser, que era solo un disuasivo de lectura,
      // no una protección real. drop de console/debugger se conserva.
      minify: 'esbuild',
      rollupOptions: {
        output: {
          // react/react-dom en su propio chunk: su hash solo cambia si se
          // actualiza la dependencia, así los usuarios no re-descargan el
          // vendor (~45 KB gz) en cada deploy de código de la app.
          // Función y no objeto: con la forma de objeto, el envoltorio CJS de
          // `react-dom` (createPortal, que pide ui.jsx) quedaba en un chunk
          // suelto de 110 bytes en cuanto ui.jsx salió de la entrada.
          manualChunks(id) {
            if (/[\\/]node_modules[\\/](react|react-dom|scheduler)[\\/]/.test(id)) return 'vendor';
            return undefined;
          },
        },
      },
    },
    esbuild: {
      drop: ['console', 'debugger'],
      legalComments: 'none',
    },
  };
});
