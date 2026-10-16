# Arnés de rendimiento — Farmaconfianza

Receta de medición de `docs/PLAN_RENDIMIENTO_BUNDLE_Y_OFFLINE.md` (§1.1 y
Apéndice A) convertida en scripts, para que el «antes» y el «después» de cada
fase se midan **igual**. Línea base del 10-10-2026: `docs/perf/BASE-20261010.md`.

**Solo GET.** El arnés nunca abre caja, ni vende, ni hace POST por su cuenta.
Navega con `pushState` (no pulsa botones del POS). La app, al arrancar, sí hace
sus propias escrituras (p. ej. `PUT /app-state/eule_companies_v1`); se cuentan
(`appWrites`) pero no se tocan, porque son parte del coste medido. La única
escritura que el arnés intercepta y contesta en local es la de `pjg_view`.

## Requisitos

- `frontend/node_modules` (usa su `playwright-core`) y Google Chrome del sistema
  (`PERF_CHROME` para otra ruta).
- Usuario de la instancia (por defecto `admin` / `farmac123`; `PERF_USER`,
  `PERF_PASS`). El primer script hace login con el formulario Qwik y guarda
  `sessionStorage` + `localStorage` en `session.json` (**ignorado por git: lleva
  el token**). Cada contexto nuevo lo reinyecta con `addInitScript`.
  `PERF_RELOGIN=1` fuerza un login nuevo.

## Scripts (ejecutar desde `frontend/qa/perf/`)

| Script | Qué mide | Salida |
|---|---|---|
| `sizes.mjs <dist/assets> [out.json] [regex]` | Por chunk: crudo / gzip-6 / brotli-11, totales y entrada (leída de `index.html`, marcada con `*`) | **M3** |
| `measure.mjs <none\|4g\|3g> [n] [out.json]` | Frío (contexto nuevo) y tibio (recarga del mismo contexto): TTFB, FCP, LCP, **tablero listo**, tanda POS, `pjg:offline-prefetch-done`, peticiones y GET de API antes de listo, kB JS/CSS/API, sesión completa, CPU del hilo principal. Medianas. `SOLO_FRIO=1` omite el tibio | **M1**, **M2** |
| `timeline.mjs [none\|4g\|3g]` (o `T4G=1`) | Cascada de una carga fría hasta «listo» (`TL_AFTER=ms` para ver más) | diagnóstico |
| `offline.mjs [cpu] [n]` | Tras la precarga: entradas y kB en IndexedDB `pjg_pos_offline/kv`, SW, Cache Storage; sin red: (a) navegar a POS / catálogo / clientes / tablero sin recargar, (b) **recargar** y (c) abrir pestaña nueva. Capturas en `out/` | offline |
| `report.mjs <dir> [resumen.json] [base.json]` | Junta los JSON de una tanda (nombres de la receta) y pinta la tabla; con `base.json` añade el % frente a la base | resumen |
| `lib.mjs` | Núcleo común (perfiles, `READY`, sesión, intercepciones, agregados) | — |

Corridas por defecto: 3 por perfil, 2 en 3G. Todos escriben JSON en `out/`
(ignorado) si no se da salida.

### Definiciones (idénticas al plan)

- **Perfiles CDP**: `none` = red real (Mac en Lima → us-east-2, RTT ≈ 120–135 ms);
  `4g` = latencia 60 ms, 9 Mbps bajada, 1,5 Mbps subida + CPU 4×;
  `3g` = 150 ms, 1,6 / 0,75 Mbps + CPU 4×. Viewport 1366×800 (`PERF_VIEWPORT=1301x775`).
- **Tablero listo**: llegó la respuesta de `/api/reports/financial-dashboard` **y**
  `.ini-hoy-cifra` muestra `S/ x.xx` (sondeo cada 50 ms).
- **Frío** = contexto nuevo, caché vacía, con sesión. **Tibio** = `reload()` en el
  mismo contexto, tras terminar la precarga.
- **Entrada**: `PERF_PATH` (por defecto `/`, como el plan). La vista de arranque
  la decide `GET /app-state/pjg_view`, estado del servidor que cualquier sesión
  cambia (el 10-10 estaba en `cash`). Para reproducir el plan el arnés reescribe
  esa respuesta **solo en su navegador** a `PERF_VIEW=dashboard` (`PERF_VIEW=`
  vacío = no tocar). Entrar directo a `/dashboard` da otra cifra (no baja el
  POS de paso: ~305 kB y ~1,6 s en frío sin perfil): no mezclar.
- **CPU**: `Performance.getMetrics` (`TaskDuration`, `ScriptDuration`), en s, hasta
  listo y al terminar la precarga. (`longtask` no emite en headless.)
- kB = 1.000 bytes.

### Cómo se leen los números

| Métrica | Campo en el JSON (`median.cold` / `median.warm`) |
|---|---|
| **M1** kB JS+CSS transferidos hasta listo, frío | `m1_kB` (= `js_kB + css_kB`, `transferSize` real). Con dist: `m1_gz6_kB` / `m1_br11_kB` |
| **M2** tablero listo, frío 4G+CPU 4× | `measure-4g.json` → `median.cold.ready` (tibio: `median.warm.ready`) |
| **M3** bundle total | `sizes.json` → `totals.code` (JS+CSS; `gz` hoy, `br` con brotli estático) |
| Peticiones / GET de API antes de listo | `reqBeforeReady` / `apiGetBeforeReady` |
| API por sesión | `sesApi_kB` (transferido) · `sesApiDecoded_kB` · `sesApiGet` |
| Precarga offline | `prefetchPosDone`, `prefetchDone` (ms desde la navegación) |
| Hilo principal | `taskReady_s`, `taskEnd_s` |
| Recarga sin red | `offline.mjs` → `reloadOffline` (`abre` o `net::…`) |

## Medir un build local contra la API real (antes de desplegar)

```bash
# 1. build (desde frontend/)
VITE_BUSINESS_MODE=farmacia VITE_API_BASE_URL=/farmaconfianza/api \
  npx vite build --base=/farmaconfianza/ --outDir /ruta/dist-candidato
# 2. medir (desde frontend/qa/perf/)
PERF_DIST=/ruta/dist-candidato node measure.mjs 4g 3 out/cand-4g.json
PERF_DIST=/ruta/dist-candidato node measure.mjs none 3 out/cand-none.json
```

Con `PERF_DIST` el documento y todo lo estático de `/farmaconfianza/*` sale del
dist local por CDP `Fetch.fulfillRequest`; API, `oauth`, `storage`, `env.js` y
`login` siguen yendo a producción. Tres avisos:

1. **M1 en modo dist = `m1_gz6_kB` / `m1_br11_kB`**, calculados con los bytes del
   archivo comprimidos con gzip-6 y brotli-11. `m1_kB` en este modo es el tamaño
   **crudo** (las respuestas sintetizadas no van comprimidas): no usarlo.
2. **La emulación de red de Chrome no frena las respuestas sintetizadas**
   (comprobado: 1 MB en 28 ms con «4G»). El arnés simula la red de lo servido
   desde el dist: RTT base `PERF_DIST_RTT` (120 ms) + latencia del perfil, enlace
   compartido FIFO a `min(PERF_DIST_MBPS=40, perfil)` y 6 conexiones; la primera
   petición paga 2 RTT (TCP + TLS). Bytes simulados = gzip-6 (`PERF_DIST_ENC=br`
   para simular brotli estático). En la recarga tibia los assets cuentan como
   caché y el documento paga un RTT.
3. Por eso **los tiempos en modo dist solo se comparan con otro dist medido en
   el mismo modo**. La base incluye el build de `da425a7` medido así
   (`base-20261010.json` → `distMode`): compara tu candidato contra esa fila, o
   mejor, mide los dos dist seguidos en la misma sesión.

**Service worker** (desde `perf/arranque` la app registra uno por instancia,
O1): el arnés anula `navigator.serviceWorker.register` por omisión, así todas
las bases se miden sin SW (`PERF_SW=allow` para medir con él). No usar
`serviceWorkers: 'block'` de Playwright: con `register()` y CDP `Fetch` tumbaba
Chrome entero en la 2.ª o 3.ª corrida. `pjg-assets.json` (mapa de chunks por
vista, lo escribe el build) también sale del dist.

No se usa `page.route`: en Playwright desactiva la caché HTTP de todo el
contexto y la recarga «tibia» pasaba a ser otra fría (305 kB de JS y 6,8 MB de
API re-bajados). Las intercepciones van por CDP `Fetch` con patrones concretos.

## Receta completa de la línea base

```bash
cd frontend/qa/perf
D=../../dist   # build de la rama a medir
node sizes.mjs $D/assets out/sizes.json
export PERF_SIZES_FROM=$D          # estima gz6/br11 de lo bajado de producción
node measure.mjs none 3 out/measure-none.json
node measure.mjs 4g 3 out/measure-4g.json
node measure.mjs 3g 2 out/measure-3g.json
PERF_VIEWPORT=1301x775 SOLO_FRIO=1 node measure.mjs none 3 out/measure-none-1301.json
T4G=1 node timeline.mjs 4g out/timeline-4g.json
node offline.mjs 1 3 out/offline-cpu1.json
node offline.mjs 4 2 out/offline-cpu4.json
PERF_DIST=$D node measure.mjs none 3 out/dist-measure-none.json
PERF_DIST=$D node measure.mjs 4g 3 out/dist-measure-4g.json
node report.mjs out out/resumen.json ../../../docs/perf/base-20261010.json   # tabla + % vs base
```

Dura ~10 minutos. No correr dos mediciones a la vez (se roban CPU) ni con un
`vite build` en paralelo.
