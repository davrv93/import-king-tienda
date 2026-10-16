// ==UserScript==
// @name         DIGEMID Fetcher — PjgFactSalud
// @namespace    https://pjgfact.pe/
// @version      1.9.0
// @description  Descarga las alertas de DIGEMID desde la IP RESIDENCIAL del navegador del boticario (Cloudflare banea al EC2 por ASN) y las entrega al backend para importar y bloquear lotes. No toca DIGEMID desde el servidor.
// @author       PjgFactSalud
// @match        https://*.pjgfactsalud.com.pe/*
// @match        https://*.pjgfact.pe/*
// @match        https://jmd-learn.online/farmaconfianza/*
// @match        http://localhost:*/*
// @connect      www.digemid.minsa.gob.pe
// @connect      digemid.minsa.gob.pe
// @connect      minsa.gob.pe
// @grant        GM_xmlhttpRequest
// @grant        GM_setValue
// @grant        GM_getValue
// @grant        GM_registerMenuCommand
// @grant        GM_notification
// @run-at       document-idle
// ==/UserScript==

/*
 * ─────────────────────────────────────────────────────────────────────────
 *  CÓMO FUNCIONA
 *  El servidor (EC2) NO puede leer digemid.minsa.gob.pe: Cloudflare banea por
 *  ASN todos los rangos de datacenter (error 1005 / HTTP 403). La única IP que
 *  sí pasa es la residencial del navegador del boticario. Este userscript, que
 *  corre en ESE navegador, hace las peticiones a DIGEMID (con permiso para
 *  saltar CORS vía GM_xmlhttpRequest) y le entrega al backend el HTML y el PDF
 *  ya descargados. El backend solo parsea, importa y bloquea (reutiliza todo
 *  el pipeline existente): /digemid-alerts/ingest/plan y /digemid-alerts/ingest.
 *
 *  Instalación:
 *    1) Instala Tampermonkey (Chrome/Edge/Firefox).
 *    2) Tampermonkey → Crear nuevo script → pega este archivo → Guardar.
 *    3) Ajusta @match arriba a tu dominio real si no es *.pjgfact.pe.
 *    4) Abre tu app e inicia sesión como siempre. El script corre solo.
 *
 *  Prueba manual: menú de Tampermonkey → "DIGEMID: sincronizar ahora".
 *  Requiere que el boticario haya iniciado sesión (usa su token) y, la primera
 *  vez, que Cloudflare no le pida captcha (si lo pide, abrir una vez
 *  https://www.digemid.minsa.gob.pe en una pestaña y resolverlo).
 * ─────────────────────────────────────────────────────────────────────────
 */

(function () {
  'use strict';

  // Página de API pura (p. ej. voucher del cotizador): no es la app, no correr.
  if (/^\/api\//.test(location.pathname)) return;

  // Marca de "extensión instalada" para que la app la detecte (Method 1: un
  // atributo en el HTML). OJO: con @grant, `window` es el sandbox de Tampermonkey
  // y la app NO lo ve; pero `document` SÍ es el de la página real (DOM compartido),
  // así que el atributo sí lo lee React. El valor lleva la versión para detectar
  // instalaciones viejas.
  //
  // Se lee de GM_info.script.version (la misma fuente que @version arriba) en
  // vez de repetir el número a mano: un literal aparte es el que quedó en
  // 1.7.1 mientras @version subía a 1.8.0, y nadie lo notó porque nada
  // compara la versión — solo se ve mal en el indicador de la app.
  try {
    var v = (typeof GM_info !== 'undefined' && GM_info.script && GM_info.script.version) || '1.8.0';
    document.documentElement.setAttribute('data-digemid-ext', v);
  } catch (_) { /* noop */ }

  // ── Configuración ────────────────────────────────────────────────────────
  const CFG = {
    // Listado público de alertas de DIGEMID.
    LISTING_URL: 'https://www.digemid.minsa.gob.pe/webDigemid/publicaciones/alertas-modificaciones/alertas/',
    // Base del API de tu app (mismo origen; nginx enruta /api al backend).
    // OJO: no basta con `origin + '/api'`. El entorno /staging se sirve bajo un
    // subpath y su API cuelga de /staging/api; con la base fija, el script pega
    // contra la raíz del dominio — es decir, contra el backend de PRODUCCIÓN —
    // y devuelve 401 con un token de staging. Se deriva del path de la app.
    API_BASE: (function () {
      // 1) La app publica su base real en env.js (window.__PJG_ENV.VITE_API_BASE_URL:
      //    '/api' en la raíz, '/staging/api' bajo subruta). Es la fuente fiable.
      try {
        var envBase = (window.__PJG_ENV && window.__PJG_ENV.VITE_API_BASE_URL) || '';
        if (envBase && envBase.charAt(0) === '/') return location.origin + envBase.replace(/\/+$/, '');
        if (/^https?:\/\//.test(envBase)) return envBase.replace(/\/+$/, '');
      } catch (e) { /* sin env.js: se deriva abajo */ }
      // 2) Prefijo de instancia a partir del bundle cargado (…/staging/assets/x.js).
      try {
        var sc = document.querySelector('script[type="module"][src*="/assets/"]');
        if (sc) {
          var u = new URL(sc.getAttribute('src'), location.href);
          var pre = u.pathname.slice(0, u.pathname.indexOf('/assets/'));
          return location.origin + pre + '/api';
        }
      } catch (e) { /* sin bundle detectable */ }
      // 3) Último recurso: primer segmento del path SOLO si no es una ruta de la
      //    app. Con el ruteo por path la URL es /hc_reporte, /catalog/123…, y
      //    tomarlo como prefijo pegaba contra /hc_reporte/api/… (405 de nginx).
      var seg = location.pathname.split('/').filter(Boolean);
      var pref = (seg.length && seg[0] !== 'api' && seg[0].indexOf('.') === -1 && /^(staging|test2|market|frigorifico|micro)$/.test(seg[0])) ? '/' + seg[0] : '';
      return location.origin + pref + '/api';
    })(),
    // Máximo de alertas nuevas a procesar por corrida (gentileza con DIGEMID).
    MAX_PER_RUN: 5,
    // Espera entre peticiones a DIGEMID, en ms (no martillar el sitio).
    THROTTLE_MS: 2500,
    // Cada cuánto se auto-sincroniza mientras la pestaña siga abierta. Se
    // re-chequea periódicamente y vuelve a llamar a DIGEMID solo si pasó este
    // intervalo desde la última corrida.
    //
    // Estuvo en 5 minutos, que era desproporcionado: DIGEMID publica a rachas
    // de una o dos semanas —106 y 107 el 4 de setiembre de 2026, 108 y 109 el
    // 15— así que en una jornada de ocho horas eran 96 rondas para encontrar,
    // casi siempre, exactamente nada. Una hora sigue siendo mucho más fino que
    // el ritmo real de publicación y pesa 12 veces menos sobre la IP de la
    // botica.
    INTERVAL_MS: 60 * 60 * 1000, // 1 hora
    // Bloquear automáticamente los lotes/productos que coincidan en inventario.
    AUTO_BLOCK: true,
    DEBUG: true,
  };

  const log = (...a) => { if (CFG.DEBUG) console.log('%c[DIGEMID]', 'color:#0a7', ...a); };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  // Aviso a la app (React) para animar el toolbar: START al empezar, DONE al
  // terminar (con resumen). La página escucha estos window.postMessage.
  const postApp = (type, data) => { try { window.postMessage(Object.assign({ type }, data || {}), '*'); } catch (_) { /* noop */ } };

  // Token de sesión (el mismo que usa tu app). Desde el 13-09-2026 la app
  // guarda la sesión en UNA sola clave y ya no copia el token suelto: se lee de
  // ahí, con las antiguas como respaldo mientras queden navegadores sin
  // actualizar.
  const getToken = () => {
    for (const k of ['pjg_oauth_session_offline', 'pjg_oauth_session']) {
      try {
        const v = JSON.parse(localStorage.getItem(k) || sessionStorage.getItem(k) || 'null');
        if (v && v.access_token) return v.access_token;
      } catch (_) { /* clave ausente o ilegible */ }
    }
    return localStorage.getItem('access_token') || localStorage.getItem('token') || '';
  };

  // ── GET a DIGEMID desde la IP residencial (salta CORS con GM_xmlhttpRequest) ─
  function gmGet(url, responseType) {
    return new Promise((resolve, reject) => {
      GM_xmlhttpRequest({
        method: 'GET',
        url,
        responseType: responseType || undefined,
        timeout: 45000,
        headers: {
          Accept: responseType === 'arraybuffer'
            ? 'application/pdf,application/octet-stream,*/*'
            : 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'es-PE,es;q=0.9,en;q=0.8',
          Referer: 'https://www.digemid.minsa.gob.pe/',
        },
        onload: (res) => {
          if (res.status >= 200 && res.status < 300) resolve(res);
          else reject(new Error('HTTP ' + res.status + ' en ' + url));
        },
        onerror: () => reject(new Error('Error de red en ' + url)),
        ontimeout: () => reject(new Error('Timeout en ' + url)),
      });
    });
  }

  // ── POST al backend (mismo origen; el tenant se resuelve por el Host) ───────
  async function apiPost(path, body) {
    const token = getToken();
    const res = await fetch(CFG.API_BASE + path, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        ...(token ? { Authorization: 'Bearer ' + token } : {}),
      },
      body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.message || 'HTTP ' + res.status);
    return data;
  }

  // ArrayBuffer → base64 (por bloques, para no reventar el call stack).
  function abToBase64(buf) {
    const bytes = new Uint8Array(buf);
    let binary = '';
    const CHUNK = 0x8000;
    for (let i = 0; i < bytes.length; i += CHUNK) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK));
    }
    return btoa(binary);
  }

  // Resuelve un href relativo contra su página base.
  const absolutize = (href, base) => {
    try { return new URL(href, base).href; } catch { return href; }
  };

  // Encuentra el enlace al PDF dentro del HTML de detalle (para bajar sus bytes).
  function findPdfUrl(html, baseUrl) {
    const m = html.match(/<a[^>]+href=["']([^"']+\.pdf)["']/i);
    return m ? absolutize(m[1].replace(/&amp;/g, '&'), baseUrl) : null;
  }

  // ── Corrida principal ──────────────────────────────────────────────────────
  let running = false;
  async function runOnce(trigger) {
    if (running) { log('Ya hay una corrida en curso.'); return; }
    if (!getToken()) {
      // Antes se salía sin avisar a la app: la pantalla se quedaba «Buscando
      // la extensión…» los 12 s completos y caía al servicio SIN decir que la
      // extensión sí está instalada pero no encontró sesión — parecía que no
      // había extensión, cuando en realidad sí corrió y desistió.
      log('Sin sesión iniciada; se omite (' + trigger + ').');
      postApp('DIGEMID_SYNC_DONE', {
        imported: 0, blocked: 0, ok: false,
        message: 'La extensión está instalada pero no encontró tu sesión en este navegador.',
      });
      return;
    }
    running = true;
    postApp('DIGEMID_SYNC_START', { trigger });
    let imported = 0, blocked = 0, ok = true, resumen = '';
    try {
      log('Descargando listado de DIGEMID… (' + trigger + ')');
      const listing = await gmGet(CFG.LISTING_URL, 'text');

      const plan = await apiPost('/digemid-alerts/ingest/plan', {
        listing_html: listing.responseText,
        limit: CFG.MAX_PER_RUN,
      });
      const pending = plan.pending || [];
      log(`Portal: ${plan.total_seen} alertas · nuevas por importar: ${pending.length}`);
      if (!pending.length) { GM_setValue('lastRun', Date.now()); resumen = 'Sin alertas nuevas.'; return; }

      for (const entry of pending) {
        try {
          const detailUrl = absolutize(entry.url_detalle, CFG.LISTING_URL);
          await sleep(CFG.THROTTLE_MS);
          const detail = await gmGet(detailUrl, 'text');

          let pdfBase64 = null;
          const pdfUrl = findPdfUrl(detail.responseText, detailUrl);
          if (pdfUrl) {
            await sleep(CFG.THROTTLE_MS);
            try {
              const pdf = await gmGet(pdfUrl, 'arraybuffer');
              pdfBase64 = abToBase64(pdf.response);
            } catch (e) { log('PDF no descargado (' + pdfUrl + '): ' + e.message); }
          }

          const r = await apiPost('/digemid-alerts/ingest', {
            auto_block: CFG.AUTO_BLOCK,
            entries: [{
              url_detalle: entry.url_detalle,
              listing_title: entry.titulo,
              detail_html: detail.responseText,
              pdf_base64: pdfBase64,
            }],
          });
          imported += r.imported || 0;
          blocked += r.blocked || 0;
          log(`  · ${entry.titulo?.slice(0, 70) || entry.url_detalle}: ${r.message}`);
        } catch (e) {
          log('Error en alerta: ' + e.message);
        }
      }

      GM_setValue('lastRun', Date.now());
      resumen = `${imported} alerta(s) importada(s), ${blocked} bloqueo(s).`;
      log('Listo. ' + resumen);
      if (imported > 0 && typeof GM_notification === 'function') {
        GM_notification({ title: 'DIGEMID', text: resumen, timeout: 6000 });
      }
    } catch (e) {
      ok = false; resumen = e.message;
      log('Fallo la corrida: ' + e.message);
    } finally {
      running = false;
      // Avisa a la app (topbar) que terminó, con el resumen para la animación.
      postApp('DIGEMID_SYNC_DONE', { imported, blocked, ok, message: resumen });
    }
  }

  // ── Disparadores ────────────────────────────────────────────────────────────
  function maybeRun() {
    const last = Number(GM_getValue('lastRun', 0)) || 0;
    if (Date.now() - last >= CFG.INTERVAL_MS) runOnce('auto');
    else log('Sincronizado hace poco; próxima corrida automática más tarde.');
  }

  if (typeof GM_registerMenuCommand === 'function') {
    GM_registerMenuCommand('DIGEMID: sincronizar ahora', () => runOnce('manual'));
    GM_registerMenuCommand('DIGEMID: buscar retiros del mercado', () => runRetiros('manual'));
  }

  // ── RETIROS DEL MERCADO (ConsultaRetiro.aspx) ──────────────────────────────
  // La grilla se carga con un POST simple (sin viewstate) a ConsultaRetiro.aspx.
  // Se scrapea por motivo (01..05, página 1 = lo más reciente) y cada grilla se
  // envía a /digemid-retiros/ingest; el backend parsea, guarda y bloquea el lote.
  const RETIRO_URL = 'https://www.digemid.minsa.gob.pe/ConsultasWeb/RetiroProductoMercado/ConsultaRetiro.aspx';
  function gmPost(url, body) {
    return new Promise((resolve, reject) => {
      GM_xmlhttpRequest({
        method: 'POST', url, data: body, timeout: 45000,
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'X-Requested-With': 'XMLHttpRequest' },
        onload: (res) => { (res.status >= 200 && res.status < 300) ? resolve(res) : reject(new Error('HTTP ' + res.status + ' en ' + url)); },
        onerror: () => reject(new Error('Error de red en ' + url)),
        ontimeout: () => reject(new Error('Timeout en ' + url)),
      });
    });
  }
  let retiroRunning = false;
  // Rango: desde el 01/01/2025 hasta HOY (la grilla ignora fechas futuras).
  const RETIRO_DESDE = '01/01/2025';
  const RETIRO_MAX_PAGINAS = 40;     // tope de seguridad por motivo
  function hoyDMY() {
    const d = new Date();
    return String(d.getDate()).padStart(2, '0') + '/' + String(d.getMonth() + 1).padStart(2, '0') + '/' + d.getFullYear();
  }

  async function runRetiros(trigger) {
    if (retiroRunning) { postApp('DIGEMID_RETIROS_DONE', { imported: 0, blocked: 0, ok: true, message: 'Ya en curso.' }); return; }
    if (!getToken()) { log('Sin sesión; retiros omitido.'); return; }
    retiroRunning = true;
    let imported = 0, blocked = 0, paginas = 0, ok = true, msg = '';
    const hasta = hoyDMY();
    try {
      log('Buscando retiros del mercado en DIGEMID (' + RETIRO_DESDE + ' → ' + hasta + ')… [' + trigger + ']');
      for (const m of ['01 ', '02 ', '03 ', '04 ', '05 ']) {
        // Se pagina hasta que la grilla venga vacía: antes solo se pedía la
        // página 1 y por eso llegaban ~41 retiros en vez de todo el histórico.
        for (let page = 1; page <= RETIRO_MAX_PAGINAS; page++) {
          const body = 'TipoDato=0&Dato=&RS=&Producto=&Lote=&Motivo=' + encodeURIComponent(m)
            + '&FechaIni=' + RETIRO_DESDE + '&FechaFin=' + hasta + '&pageNo=' + page;
          const res = await gmPost(RETIRO_URL, body);
          const r = await apiPost('/digemid-retiros/ingest', { grid_html: res.responseText });
          paginas++;
          imported += r.imported || 0; blocked += r.blocked || 0;
          await sleep(CFG.THROTTLE_MS);

          if (!r.parsed) {
            // OJO: cuando DIGEMID limita el ritmo devuelve la grilla VACÍA, no un
            // error. Si cortáramos al primer vacío, un hipo nos dejaría a medias.
            // Reintentamos la MISMA página con más espera; solo si vuelve vacía
            // damos por terminado el motivo.
            await sleep(CFG.THROTTLE_MS * 2);
            const res2 = await gmPost(RETIRO_URL, body);
            const r2 = await apiPost('/digemid-retiros/ingest', { grid_html: res2.responseText });
            paginas++;
            imported += r2.imported || 0; blocked += r2.blocked || 0;
            await sleep(CFG.THROTTLE_MS);
            if (!r2.parsed) break;                  // vacía dos veces → fin real
          }
          postApp('DIGEMID_RETIROS_PROGRESS', { motivo: m.trim(), page, imported });
        }
      }
      msg = imported + ' retiro(s) nuevo(s), ' + blocked + ' bloqueo(s) · ' + paginas + ' páginas.';
      log('Retiros listo. ' + msg);
    } catch (e) { ok = false; msg = e.message; log('Retiros falló: ' + e.message); }
    finally { retiroRunning = false; postApp('DIGEMID_RETIROS_DONE', { imported, blocked, ok, message: msg }); }
  }

  // Detalle de UN retiro (ventana "Ver detalle" de DIGEMID). La app pide
  // DIGEMID_RETIRO_DETAIL {id, cod}; bajamos ConsultaRetiroDetalle.aspx?CodRetiro=cod
  // y devolvemos el HTML crudo (el backend lo parsea y cachea).
  const DETAIL_URL = 'https://www.digemid.minsa.gob.pe/ConsultasWeb/RetiroProductoMercado/ConsultaRetiroDetalle.aspx?CodRetiro=';
  async function runRetiroDetail(id, cod) {
    try {
      if (!cod) { postApp('DIGEMID_RETIRO_DETAIL_RESULT', { id, error: 'sin-cod' }); return; }
      const res = await gmGet(DETAIL_URL + encodeURIComponent(cod), 'text');
      postApp('DIGEMID_RETIRO_DETAIL_RESULT', { id, html: res.responseText });
    } catch (e) {
      log('Detalle retiro ' + cod + ' falló: ' + e.message);
      postApp('DIGEMID_RETIRO_DETAIL_RESULT', { id, error: e.message });
    }
  }

  // Botones de la app: DIGEMID_SYNC_NOW (alertas) / DIGEMID_RETIROS_SYNC_NOW (retiros) /
  // DIGEMID_RETIRO_DETAIL (ver detalle de un retiro puntual).
  window.addEventListener('message', (e) => {
    if (!e || !e.data) return;
    if (e.origin !== location.origin) return; // solo acepta mensajes de la propia app (no de un opener/iframe hostil)
    if (e.data.type === 'DIGEMID_SYNC_NOW') {
      log('Forzado desde la app (Sincronizar alertas).');
      runOnce('force');
    } else if (e.data.type === 'DIGEMID_RETIROS_SYNC_NOW') {
      runRetiros('force');
    } else if (e.data.type === 'DIGEMID_RETIRO_DETAIL') {
      runRetiroDetail(e.data.id, e.data.cod);
    }
  });

  // Al cargar la app (deja que termine de montar/loguear) y luego cada cinco
  // minutos. No hace falta afinar más: el que decide es INTERVAL_MS, y este
  // temporizador solo comprueba si ya toca. A un minuto despertaba 60 veces
  // por hora para no hacer nada 59 de ellas.
  setTimeout(maybeRun, 8000);
  setInterval(maybeRun, 5 * 60 * 1000);
})();
