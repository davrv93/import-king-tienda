// ==UserScript==
// @name         GeoMarket Datos Oficiales — PNP · RENIPRESS · MINSA → PjgFactSalud
// @namespace    https://pjgfactsalud.com.pe/
// @version      2.1.7
// @description  Trae desde TU navegador (red residencial) los datos que el servidor EC2 tiene bloqueados por IP: denuncias del Mapa del Delito PNP (tu zona + todos los distritos de Lima), IPRESS oficiales de RENIPRESS y epidemiología MINSA. Se sincroniza solo, una vez por semana, sin botón flotante.
// @author       PjgFactSalud
// @match        https://boticalima.pjgfactsalud.com.pe/*
// @match        https://*.pjgfactsalud.com.pe/*
// @updateURL    https://boticalima.pjgfactsalud.com.pe/geomarket-seguridad.user.js
// @downloadURL  https://boticalima.pjgfactsalud.com.pe/geomarket-seguridad.user.js
// @connect      seguridadciudadana.mininter.gob.pe
// @connect      datosabiertos.gob.pe
// @connect      www.datosabiertos.gob.pe
// @connect      pjgfactsalud.com.pe
// @connect      self
// @grant        GM_xmlhttpRequest
// @grant        GM_addStyle
// @grant        unsafeWindow
// @run-at       document-idle
// @noframes
// ==/UserScript==

/*
 * QUÉ HACE (todo en segundo plano, ~1 vez por semana):
 *  1) Seguridad de tu zona: denuncias PNP a 1 km (Mapa del Delito MININTER).
 *  2) Todos los distritos de Lima: conteo de denuncias por distrito.
 *  3) IPRESS oficiales: establecimientos de salud georreferenciados (RENIPRESS,
 *     datosabiertos.gob.pe) a ≤3 km de tu botica.
 *  4) Epidemiología MINSA: casos por enfermedad en tu región.
 * El servidor no puede pedir estas fuentes (bloqueo de IP AWS); tu navegador sí.
 * No se envía ningún dato personal — solo agregados públicos.
 *
 * INSTALAR: Tampermonkey → Crear nuevo script → pega esto → guarda. Luego abre
 * tu sistema; verás el widget abajo a la derecha.
 */

(function () {
  'use strict';

  // Marca de "complemento instalado" para que la app lo detecte y NO muestre el
  // aviso de instalar cuando ya está puesto (document es el de la página real,
  // aunque window esté en el sandbox de Tampermonkey).
  try { document.documentElement.setAttribute('data-gmkt-ext', '2.1.5'); } catch (e) { /* noop */ }

  // Logs visibles en la consola del navegador (F12 → Console) para diagnosticar.
  const LOG = (...a) => console.log('%c[GeoMarket]', 'color:#0e9384;font-weight:bold', ...a);
  const ERR = (...a) => console.error('%c[GeoMarket]', 'color:#dc2626;font-weight:bold', ...a);

  const ORIGIN = location.origin;
  // La base NO puede ser solo el origen: el entorno /staging se sirve bajo un
  // subpath y su API cuelga de /staging/api. Con la base fija, este script
  // pegaría contra el backend de PRODUCCIÓN desde staging.
  const BASE_APP = ORIGIN + location.pathname.replace(/[^/]*$/, '').replace(/\/$/, '');
  const API = BASE_APP + '/api/apphub/apps/geomarket-google';
  LOG('Complemento v2.1.7 cargado. La sincronización es silenciosa; ábrela desde el botón "🛰️ Sincronizar" en Datos Oficiales / GeoMarket.');
  const MININTER = 'https://seguridadciudadana.mininter.gob.pe/arcgis/rest/services/servicios_ogc/denuncias/MapServer/0/query';
  const DA = 'https://www.datosabiertos.gob.pe';
  const AUTO_EVERY_MS = 24 * 60 * 60 * 1000;  // revisa a diario; cada tarea decide por su frescura
  const LAST_KEY = 'gmkt_of_last_run';
  const TASKS_KEY = 'gmkt_of_tasks';          // qué tareas sincronizar (elige el usuario)
  const ALL_TASKS = ['crime', 'lima', 'ipress', 'epi'];
  function enabledTasks(override) {
    if (Array.isArray(override) && override.length) return override;
    try { const v = JSON.parse(localStorage.getItem(TASKS_KEY) || 'null'); if (Array.isArray(v) && v.length) return v; } catch (e) { /* */ }
    return ALL_TASKS.slice();
  }

  // Centroides de los distritos de la provincia de Lima (aprox.) para el conteo
  // por distrito reutilizando la consulta puntual que ya funciona (radio 2 km).
  const LIMA = [
    ['Lima', -12.0464, -77.0428], ['Ate', -12.0261, -76.9186], ['Barranco', -12.1489, -77.0206],
    ['Breña', -12.0589, -77.0503], ['Carabayllo', -11.8979, -77.0327], ['Chaclacayo', -11.9761, -76.7676],
    ['Chorrillos', -12.1717, -77.0206], ['Cieneguilla', -12.1186, -76.8103], ['Comas', -11.9469, -77.0611],
    ['El Agustino', -12.0426, -76.9997], ['Independencia', -11.9903, -77.0533], ['Jesús María', -12.0740, -77.0492],
    ['La Molina', -12.0790, -76.9447], ['La Victoria', -12.0679, -77.0161], ['Lince', -12.0876, -77.0364],
    ['Los Olivos', -11.9585, -77.0700], ['Lurigancho', -11.9411, -76.7017], ['Lurín', -12.2725, -76.8686],
    ['Magdalena del Mar', -12.0917, -77.0719], ['Miraflores', -12.1211, -77.0296], ['Pachacámac', -12.2286, -76.8447],
    ['Pucusana', -12.4797, -76.7972], ['Pueblo Libre', -12.0764, -77.0631], ['Puente Piedra', -11.8664, -77.0736],
    ['Punta Hermosa', -12.3339, -76.8253], ['Punta Negra', -12.3644, -76.7936], ['Rímac', -12.0272, -77.0294],
    ['San Bartolo', -12.3897, -76.7783], ['San Borja', -12.1050, -76.9989], ['San Isidro', -12.0972, -77.0369],
    ['San Juan de Lurigancho', -11.9847, -77.0072], ['San Juan de Miraflores', -12.1594, -76.9714],
    ['San Luis', -12.0756, -76.9964], ['San Martín de Porres', -12.0231, -77.0906], ['San Miguel', -12.0772, -77.0919],
    ['Santa Anita', -12.0431, -76.9722], ['Santa María del Mar', -12.4083, -76.7772], ['Santa Rosa', -11.7981, -77.1656],
    ['Santiago de Surco', -12.1450, -76.9950], ['Surquillo', -12.1122, -77.0181], ['Villa El Salvador', -12.2136, -76.9364],
    ['Villa María del Triunfo', -12.1600, -76.9400], ['Ancón', -11.7758, -77.1769],
  ];

  // Datasets MINSA (CKAN) para epidemiología (slug del dataset en datosabiertos).
  const EPI_DATASETS = [
    { name: 'Dengue', slug: 'vigilancia-epidemiológica-de-dengue' },
    { name: 'IRA', slug: 'vigilancia-epidemiologica-de-infecciones-respiratorias-agudas-ira' },
    { name: 'EDA', slug: 'vigilancia-epidemiológica-de-enfermedad-diarreica-aguda-eda' },
  ];
  const RENIPRESS_DATASET = 'registro-nacional-de-entidades-prestadoras-de-servicios-de-salud-renipress';

  // ── Token de sesión ────────────────────────────────────────────────────────
  function getToken() {
    for (const store of [sessionStorage, localStorage]) {
      try {
        const raw = store.getItem('pjg_oauth_session') || store.getItem('pjg_oauth_session_offline');
        if (raw) { const j = JSON.parse(raw); if (j && j.access_token) return j.access_token; }
      } catch (e) { /* sigue */ }
      const t = store.getItem('access_token') || store.getItem('token');
      if (t) return t;
    }
    return null;
  }

  // ── HTTP helpers (con diagnóstico: estado + detección de reto anti-bot) ──────
  // datosabiertos.gob.pe suele estar tras Cloudflare: si en vez del dato llega
  // la página del reto, lo detectamos y damos un mensaje accionable.
  const looksBlocked = (t) => /just a moment|cloudflare|attention required|enable javascript|captcha|<title>\s*4\d\d/i.test((t || '').slice(0, 2000));

  function gmJson(url) {
    return new Promise((resolve, reject) => {
      GM_xmlhttpRequest({
        method: 'GET', url, timeout: 30000,
        onload: (r) => {
          if (r.status >= 400) return reject(new Error('HTTP ' + r.status));
          if (looksBlocked(r.responseText)) return reject(new Error('reto anti-bot (Cloudflare)'));
          try { resolve(JSON.parse(r.responseText)); } catch (e) { reject(new Error('respuesta no-JSON (HTTP ' + r.status + ')')); }
        },
        onerror: (r) => reject(new Error('red' + (r && r.status ? ' HTTP ' + r.status : ''))),
        ontimeout: () => reject(new Error('timeout')),
      });
    });
  }
  // GET de texto con tope de tamaño (evita colgar el navegador con CSV enormes).
  function gmText(url, maxBytes) {
    return new Promise((resolve, reject) => {
      const req = GM_xmlhttpRequest({
        method: 'GET', url, timeout: 90000,
        onprogress: (p) => { if (maxBytes && p.loaded > maxBytes) { try { req.abort(); } catch (e) {} reject(new Error('archivo > ' + Math.round(maxBytes / 1048576) + ' MB')); } },
        onload: (r) => {
          if (r.status >= 400) return reject(new Error('HTTP ' + r.status));
          if (looksBlocked(r.responseText)) return reject(new Error('reto anti-bot (Cloudflare)'));
          resolve(r.responseText || '');
        },
        onerror: (r) => reject(new Error('red' + (r && r.status ? ' HTTP ' + r.status : ''))),
        ontimeout: () => reject(new Error('timeout')),
      });
    });
  }
  // GET de un RANGO de bytes (para leer solo la cola de un CSV enorme). Aborta
  // si el servidor ignora el Range y empieza a mandar el archivo completo.
  function gmRangeText(url, start, end, maxBytes) {
    return new Promise((resolve, reject) => {
      const req = GM_xmlhttpRequest({
        method: 'GET', url, timeout: 90000, headers: { Range: `bytes=${start}-${end}` },
        onprogress: (p) => { if (maxBytes && p.loaded > maxBytes) { try { req.abort(); } catch (e) {} reject(new Error('rango no soportado')); } },
        onload: (r) => {
          if (r.status >= 400) return reject(new Error('HTTP ' + r.status));
          if (looksBlocked(r.responseText)) return reject(new Error('reto anti-bot (Cloudflare)'));
          let total = null;
          const m = /content-range:\s*bytes\s+\d+-\d+\/(\d+)/i.exec(r.responseHeaders || '');
          if (m) total = parseInt(m[1], 10);
          resolve({ text: r.responseText || '', status: r.status, total, partial: r.status === 206 });
        },
        onerror: () => reject(new Error('red')), ontimeout: () => reject(new Error('timeout')),
      });
    });
  }
  function apiGet(path) {
    const token = getToken();
    return new Promise((resolve, reject) => {
      GM_xmlhttpRequest({
        method: 'GET', url: API + path, timeout: 20000,
        headers: token ? { Authorization: 'Bearer ' + token } : {},
        onload: (r) => { try { resolve(JSON.parse(r.responseText)); } catch (e) { reject(new Error('api no-JSON')); } },
        onerror: () => reject(new Error('api error')), ontimeout: () => reject(new Error('api timeout')),
      });
    });
  }
  function apiPost(path, body) {
    const token = getToken();
    return new Promise((resolve, reject) => {
      GM_xmlhttpRequest({
        method: 'POST', url: API + path, timeout: 25000,
        headers: Object.assign({ 'Content-Type': 'application/json' }, token ? { Authorization: 'Bearer ' + token } : {}),
        data: JSON.stringify(body),
        onload: (r) => { try { resolve(JSON.parse(r.responseText)); } catch (e) { resolve({ raw: r.responseText }); } },
        onerror: () => reject(new Error('api post error')), ontimeout: () => reject(new Error('api post timeout')),
      });
    });
  }
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const haversine = (a, b, c, d) => {
    const R = 6371000, t = (x) => x * Math.PI / 180;
    const dLat = t(c - a), dLng = t(d - b);
    const s = Math.sin(dLat / 2) ** 2 + Math.cos(t(a)) * Math.cos(t(c)) * Math.sin(dLng / 2) ** 2;
    return R * 2 * Math.atan2(Math.sqrt(s), Math.sqrt(1 - s));
  };

  // ── MININTER: denuncias a 1 km de un punto (detalle) ─────────────────────────
  const geoQ = (lat, lng, dist) => `geometry=${lng},${lat}&geometryType=esriGeometryPoint&inSR=4326&distance=${dist}&units=esriSRUnit_Meter`;
  async function crimeCount(lat, lng, dist) {
    const res = await gmJson(`${MININTER}?where=1=1&${geoQ(lat, lng, dist)}&returnCountOnly=true&f=json`);
    return res && typeof res.count === 'number' ? res.count : null;
  }
  async function crimeGroup(lat, lng, dist, field) {
    const stats = encodeURIComponent(JSON.stringify([{ statisticType: 'count', onStatisticField: 'id_dgc', outStatisticFieldName: 'n' }]));
    const res = await gmJson(`${MININTER}?where=1=1&${geoQ(lat, lng, dist)}&outStatistics=${stats}&groupByFieldsForStatistics=${field}&f=json`);
    const out = {};
    (res.features || []).forEach((f) => { const k = (f.attributes[field] ?? '—') + ''; out[k] = f.attributes.n || 0; });
    return out;
  }
  async function crimePoint(lat, lng) {
    const total = await crimeCount(lat, lng, 1000);
    if (total === null) throw new Error('MININTER sin conteo');
    const por_materia = await crimeGroup(lat, lng, 1000, 'materia_hecho');
    const por_turno = await crimeGroup(lat, lng, 1000, 'turno_hecho');
    return { total_1km: total, por_materia, por_turno };
  }

  // ── CSV util ─────────────────────────────────────────────────────────────────
  function splitCsvLine(line, delim) {
    const out = []; let cur = '', q = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (q) { if (ch === '"') { if (line[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += ch; }
      else if (ch === '"') q = true;
      else if (ch === delim) { out.push(cur); cur = ''; }
      else cur += ch;
    }
    out.push(cur); return out;
  }
  const norm = (s) => (s || '').toString().toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').trim();
  function colIndex(headers, ...cands) {
    const H = headers.map(norm);
    for (const c of cands) { const i = H.findIndex((h) => h.includes(norm(c))); if (i >= 0) return i; }
    return -1;
  }

  // Descubre la URL de un CSV desde la página del dataset (CKAN).
  async function resolveCsv(slug, pattern) {
    const html = await gmText(`${DA}/dataset/${encodeURI(slug)}`, 6 * 1024 * 1024);
    const re = /\/sites\/default\/files\/[^"'\s]+?\.csv/gi;
    const found = [...new Set((html.match(re) || []))];
    const pick = pattern ? found.filter((u) => pattern.test(u)) : found;
    const list = (pick.length ? pick : found);
    if (!list.length) throw new Error('sin CSV en el dataset');
    // El más reciente suele ser el último listado; probamos el primero que abra.
    return DA + list[list.length - 1];
  }

  // ── Tarea: IPRESS oficiales (RENIPRESS) cerca de la botica ───────────────────
  async function taskRenipress(loc, onStep) {
    onStep('Bajando registro RENIPRESS…', 55);
    const url = await resolveCsv(RENIPRESS_DATASET, /RENIPRESS/i);
    LOG('RENIPRESS CSV:', url);
    const text = await gmText(url, 90 * 1024 * 1024);
    const lines = text.split(/\r?\n/).filter((l) => l.length);
    if (lines.length < 2) throw new Error('CSV RENIPRESS vacío');
    // Delimitador por votación (el que más columnas produce en el encabezado).
    const head0 = lines[0].replace(/^﻿/, '');
    const delim = [';', ',', '\t', '|'].map((d) => [d, head0.split(d).length]).sort((a, b) => b[1] - a[1])[0][0];
    const H = splitCsvLine(head0, delim);
    LOG('RENIPRESS encabezados (' + H.length + ' cols, delim "' + (delim === '\t' ? 'TAB' : delim) + '"):', H.join(' | '));
    const iLat = colIndex(H, 'latitud', 'coordenada y', 'gis_latitud', 'norte');
    const iLng = colIndex(H, 'longitud', 'coordenada x', 'gis_longitud', 'este');
    if (iLat < 0 || iLng < 0) throw new Error('sin columnas lat/long — encabezados: ' + H.slice(0, 14).join(' | '));
    const iName = colIndex(H, 'nombre de la ipress', 'nombre del establecimiento', 'nombre');
    const iCat = colIndex(H, 'categoria de la ipress', 'categoria');
    const iKind = colIndex(H, 'tipo de establecimiento', 'clasificacion de la ipress');
    const iAddr = colIndex(H, 'direccion de la ipress', 'direccion');
    const iPhone = colIndex(H, 'telefono de la ipress', 'telefono');
    const iHours = colIndex(H, 'horario de la ipress', 'horario');
    const iEstado = colIndex(H, 'estado de la ipress', 'estado');
    onStep('Filtrando IPRESS de tu zona…', 70);
    const items = [];
    for (let i = 1; i < lines.length; i++) {
      if (!lines[i]) continue;
      const c = splitCsvLine(lines[i], delim);
      const la = parseFloat((c[iLat] || '').replace(',', '.')), lo = parseFloat((c[iLng] || '').replace(',', '.'));
      if (!isFinite(la) || !isFinite(lo)) continue;
      if (haversine(loc.lat, loc.lng, la, lo) > 3000) continue;
      items.push({
        name: iName >= 0 ? c[iName] : 'IPRESS', lat: la, lng: lo,
        category: iCat >= 0 ? c[iCat] : '', kind: iKind >= 0 ? c[iKind] : '',
        address: iAddr >= 0 ? c[iAddr] : '', phone: iPhone >= 0 ? c[iPhone] : '',
        hours: iHours >= 0 ? c[iHours] : '', estado: iEstado >= 0 ? c[iEstado] : '',
      });
      if (items.length >= 120) break;
    }
    await apiPost('/renipress-ingest', { items });
    return items.length;
  }

  // ── Tarea: epidemiología MINSA (CKAN: DataStore si está activo, si no CSV) ────
  async function ckanResources(slug) {
    const j = await gmJson(`${DA}/api/3/action/package_show?id=${encodeURIComponent(slug)}`);
    return (j && j.result && j.result.resources) || [];
  }
  // Analiza el encabezado: delimitador + índices de departamento y año.
  function parseHeader(headText) {
    const line0 = (headText.split(/\r?\n/)[0] || '').replace(/^﻿/, '');
    const delim = [';', ',', '\t', '|'].map((d) => [d, line0.split(d).length]).sort((a, b) => b[1] - a[1])[0][0];
    const H = splitCsvLine(line0, delim);
    let iDep = colIndex(H, 'departamento', 'dpto', 'diresa', 'region', 'depa');
    let iAno = colIndex(H, 'ano', 'año', 'anio', 'year');
    // Muchos CSV de MINSA vienen SIN encabezado (la 1ª línea ya es dato, p.ej.
    // "ANCASH|HUARAZ|HUARAZ|2000|..."): en ese caso el departamento es la 1ª
    // columna y el año la 1ª columna de 4 dígitos. Así no revienta con
    // "sin columna departamento".
    const headerless = iDep < 0;
    if (headerless) {
      iDep = 0;
      if (iAno < 0) { const j = H.findIndex((x) => /^(19|20)\d{2}$/.test(String(x).trim())); iAno = j >= 0 ? j : 3; }
    }
    return { H, delim, iDep, iAno, headerless };
  }
  // Cuenta filas del departamento (casos de los últimos 2 años) sobre un bloque
  // de texto ya cargado. skipFirst descarta la 1ª línea (parcial en un rango).
  function countRows(text, hp, depa, skipFirst) {
    const lines = text.split(/\r?\n/);
    if (skipFirst) lines.shift();
    const nd = norm(depa); const yc = {}; let maxYear = 0;
    for (const ln of lines) {
      if (!ln) continue;
      const c = splitCsvLine(ln, hp.delim);
      if (hp.iDep < 0 || c.length <= hp.iDep) continue;
      const dv = norm(c[hp.iDep]);
      if (dv !== nd && !dv.includes(nd)) continue;
      const y = hp.iAno >= 0 ? parseInt(c[hp.iAno], 10) : 0;
      if (y > maxYear) maxYear = y;
      yc[y] = (yc[y] || 0) + 1;
    }
    let casos = 0;
    Object.keys(yc).forEach((y) => { if (parseInt(y, 10) >= maxYear - 1) casos += yc[y]; });
    return { casos, ano: maxYear };
  }
  async function taskEpidemio(departamento, onStep) {
    if (!departamento) throw new Error('sin región (revisa la ubicación de tu botica)');
    const depa = departamento.toUpperCase();
    const diseases = []; let idx = 0, lastErr = null;
    for (const ds of EPI_DATASETS) {
      idx++;
      onStep(`Epidemiología: ${ds.name}…`, 78 + idx * 3);
      try {
        const resources = await ckanResources(ds.slug).catch(() => []);
        let casos = 0, ano = 0;
        const active = resources.filter((r) => r.datastore_active);
        if (active.length) {
          const filters = encodeURIComponent(JSON.stringify({ departamento: depa }));
          const j = await gmJson(`${DA}/api/3/action/datastore_search?resource_id=${active[0].id}&filters=${filters}&limit=5000`);
          const recs = (j && j.result && j.result.records) || [];
          recs.forEach((r) => { const y = parseInt(r.ano || r['año'] || r.anio || 0, 10); if (y > ano) ano = y; });
          casos = recs.filter((r) => parseInt(r.ano || r['año'] || r.anio || 0, 10) >= (ano - 1)).length;
        } else {
          // La API no expone el CSV → descubrirlo desde la página del dataset.
          let csvUrl = (resources.find((r) => /csv/i.test(r.format || '') || /\.csv(\?|$)/i.test(r.url || '')) || {}).url;
          if (!csvUrl) { try { csvUrl = await resolveCsv(ds.slug); } catch (er) { /* */ } }
          if (!csvUrl) { lastErr = 'sin CSV (API y página)'; continue; }
          LOG('Epidemio', ds.name, 'CSV:', csvUrl);
          // Sonda: lee los primeros 4 KB por rango → obtiene el encabezado y, si
          // el servidor soporta Range, el tamaño total del archivo.
          const probe = await gmRangeText(csvUrl, 0, 4095, 2 * 1024 * 1024).catch((e) => ({ err: e.message }));
          if (probe.err) { lastErr = probe.err; continue; }
          const hp = parseHeader(probe.text);
          if (hp.iDep < 0) { lastErr = 'CSV sin columna departamento (' + hp.H.slice(0, 8).join('|') + ')'; continue; }
          let r;
          if (probe.partial && probe.total && probe.total > 12 * 1024 * 1024) {
            // Archivo enorme → leer SOLO la cola (~16 MB): casos más recientes.
            const TAIL = 16 * 1024 * 1024;
            const tail = await gmRangeText(csvUrl, Math.max(probe.text.length, probe.total - TAIL), probe.total - 1, TAIL + 4 * 1024 * 1024);
            r = countRows(tail.text, hp, depa, true);
            LOG('Epidemio', ds.name, '(cola', Math.round(TAIL / 1048576) + 'MB de', Math.round(probe.total / 1048576) + 'MB) →', r.casos, 'casos', r.ano);
            if (!r.casos) lastErr = 'sin casos recientes de ' + depa + ' en la cola';
          } else {
            // Chico o sin soporte de rango → descarga completa con tope.
            const text = await gmText(csvUrl, 90 * 1024 * 1024);
            r = countRows(text, hp, depa, false);
            LOG('Epidemio', ds.name, '(completo) →', r.casos, 'casos', r.ano);
          }
          casos = r.casos; ano = r.ano;
        }
        if (casos > 0) diseases.push({ name: ds.name, casos, ano, ambito: departamento });
        else if (!lastErr) lastErr = 'sin casos para ' + depa;
      } catch (e) { lastErr = e.message; }
    }
    if (!diseases.length) throw new Error(lastErr || 'sin datos');
    await apiPost('/epidemio-ingest', { departamento, diseases });
    return diseases.length;
  }

  // ── Tarea: denuncias de todos los distritos de Lima ──────────────────────────
  async function taskLima(onStep) {
    const distritos = [];
    for (let i = 0; i < LIMA.length; i++) {
      const [name, lat, lng] = LIMA[i];
      onStep(`Distritos de Lima ${i + 1}/${LIMA.length}: ${name}`, 20 + Math.round(40 * i / LIMA.length));
      try {
        const total = await crimeCount(lat, lng, 2000);
        if (total !== null) {
          // Desglose por tipo y turno de cada distrito (para el detalle del reporte).
          const por_materia = await crimeGroup(lat, lng, 2000, 'materia_hecho').catch(() => ({}));
          const por_turno = await crimeGroup(lat, lng, 2000, 'turno_hecho').catch(() => ({}));
          distritos.push({ name, total, por_materia, por_turno });
        }
      } catch (e) { /* saltar distrito */ }
      await sleep(120);
    }
    if (distritos.length) await apiPost('/crime-bulk-ingest', { distritos });
    return distritos.length;
  }

  // ── Widget ────────────────────────────────────────────────────────────────────
  GM_addStyle(`
    #gmkt-of { position: fixed; right: 18px; bottom: 18px; z-index: 2147483647; background:#fff; color:#0f172a;
      width: 320px; overflow:hidden; font:13px/1.5 -apple-system,"Segoe UI",Roboto,sans-serif;
      border:1px solid #e2e8f0; border-radius:16px; box-shadow:0 18px 50px rgba(15,23,42,.22); }
    #gmkt-of .hd { background:linear-gradient(135deg,#067a6f,#0e9384); color:#fff; padding:11px 14px; display:flex; align-items:center; gap:8px; font-weight:700; }
    #gmkt-of .hd .dot { width:9px;height:9px;border-radius:50%;background:#a7f3d0; }
    #gmkt-of .hd.busy .dot { animation:gmp 1.2s infinite; }
    @keyframes gmp { 0%{box-shadow:0 0 0 0 rgba(167,243,208,.7)} 70%{box-shadow:0 0 0 7px rgba(167,243,208,0)} 100%{box-shadow:0 0 0 0 rgba(167,243,208,0)} }
    #gmkt-of .hd .x { margin-left:auto; cursor:pointer; opacity:.85; font-size:16px; }
    #gmkt-of .bd { padding:13px 14px; }
    #gmkt-of .big { font-size:20px; font-weight:850; }
    #gmkt-of .sub { color:#64748b; font-size:11.5px; }
    #gmkt-of .tasks { margin-top:10px; display:flex; flex-direction:column; gap:5px; }
    #gmkt-of .tk { display:flex; align-items:center; gap:7px; font-size:12px; }
    #gmkt-of .row { display:flex; gap:7px; margin-top:12px; }
    #gmkt-of button { flex:1; border:0; border-radius:10px; padding:9px 10px; cursor:pointer; font-weight:700; font-size:12.5px; }
    #gmkt-of .pri { background:#067a6f; color:#fff; }
    #gmkt-of .gh { background:#f1f5f9; color:#334155; flex:0 0 auto; padding:9px 12px; }
    #gmkt-of .bar { height:6px; border-radius:4px; background:#e2e8f0; overflow:hidden; margin-top:10px; }
    #gmkt-of .bar > i { display:block; height:100%; width:0; background:#067a6f; transition:width .4s; }
  `);

  const TASK_LABELS = { crime: 'Seguridad de tu zona', lima: 'Distritos de Lima', ipress: 'IPRESS oficiales', epi: 'Epidemiología MINSA' };
  const box = document.createElement('div');
  box.id = 'gmkt-of';
  box.innerHTML = `
    <div class="hd" id="of-hd"><span class="dot"></span>Datos oficiales de salud y seguridad<span class="x" id="of-x">×</span></div>
    <div class="bd">
      <div class="big" id="of-title">Listo</div>
      <div class="sub" id="of-msg">Traeré los datos públicos de tu zona.</div>
      <div class="tasks" id="of-tasks"></div>
      <div class="bar" id="of-barwrap" style="display:none"><i id="of-bar"></i></div>
      <div class="row"><button class="pri" id="of-run">Sincronizar ahora</button><button class="gh" id="of-hide">Ocultar</button></div>
    </div>`;
  const $ = (id) => document.getElementById(id);
  const taskState = {};
  const taskNote = {};
  // `taskNote` y el mensaje de cabecera traen texto de respuestas de TERCEROS
  // (mininter, datosabiertos): iban a innerHTML dentro del origen de la app.
  // Se escapan (auditoría 13-09-2026 · B-03).
  const esc = (v) => String(v == null ? '' : v)
    .replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  function renderTasks() {
    $('of-tasks').innerHTML = Object.keys(TASK_LABELS).map((k) => {
      const s = taskState[k] || 'pend';
      const ico = s === 'ok' ? '✅' : s === 'run' ? '⏳' : s === 'skip' ? '⏭️' : s === 'err' ? '⚠️' : '•';
      const note = taskNote[k] ? ` <span style="color:#94a3b8">— ${esc(taskNote[k])}</span>` : '';
      return `<div class="tk"><span>${ico}</span><span>${esc(TASK_LABELS[k])}${note}</span></div>`;
    }).join('');
  }
  const mark = (k, s, note) => {
    taskState[k] = s; if (note !== undefined) taskNote[k] = note; renderTasks();
    if (s === 'ok') LOG('✓', TASK_LABELS[k] + ':', note || 'ok');
    else if (s === 'err') ERR('✗', TASK_LABELS[k] + ':', note || 'error');
    else if (s === 'skip') LOG('⏭', TASK_LABELS[k] + ':', note || 'omitido');
  };
  function setTitle(t, m, busy, progress) {
    $('of-title').textContent = t; if (m != null) $('of-msg').textContent = String(m);
    $('of-hd').className = 'hd' + (busy ? ' busy' : '');
    $('of-barwrap').style.display = progress != null ? 'block' : 'none';
    if (progress != null) $('of-bar').style.width = progress + '%';
  }
  function notifyApp() { try { (unsafeWindow || window).dispatchEvent(new CustomEvent('gmkt:crime-updated')); } catch (e) {} }

  // ── Orquestador ───────────────────────────────────────────────────────────────
  let running = false;
  async function run(force, tasksOverride) {
    if (running) return;
    if (!getToken()) { setTitle('Inicia sesión', 'Entra a tu sistema y reintento solo.'); return; }
    running = true;
    const on = enabledTasks(tasksOverride);
    Object.keys(TASK_LABELS).forEach((k) => { taskState[k] = 'pend'; taskNote[k] = ''; }); renderTasks();
    let any = false;
    try {
      setTitle('Revisando…', 'Viendo qué falta actualizar.', true, 8);
      LOG('Sincronizando… (force=' + !!force + ') tareas:', on.join(', '));
      const [cp, hp] = await Promise.all([apiGet('/crime-pending').catch((e) => { ERR('crime-pending falló', e.message); return null; }), apiGet('/health-pending').catch((e) => { ERR('health-pending falló', e.message); return null; })]);
      LOG('crime-pending:', cp, '· health-pending:', hp);
      const loc = (cp && cp.locations && cp.locations[0]) || (hp && hp.location) || null;
      if (!loc) { setTitle('Falta ubicación', 'Configura la dirección en GeoMarket Google primero.'); taskState.crime = 'skip'; renderTasks(); return; }
      const lat = loc.lat, lng = loc.lng;

      // 1) Seguridad puntual (solo si está elegida y falta o pasó la semana).
      if (!on.includes('crime')) mark('crime', 'skip', 'no seleccionada');
      else if (force || !cp || cp.locations[0].stale) {
        mark('crime', 'run');
        setTitle('Seguridad de tu zona…', 'Consultando el Mapa del Delito PNP.', true, 12);
        try { const c = await crimePoint(lat, lng); await apiPost('/crime-ingest', { lat, lng, ...c }); mark('crime', 'ok', c.total_1km.toLocaleString('es-PE') + ' denuncias'); any = true; }
        catch (e) { mark('crime', 'err', e.message); }
      } else mark('crime', 'skip', 'al día');

      // 2) Todos los distritos de Lima.
      if (!on.includes('lima')) mark('lima', 'skip', 'no seleccionada');
      else if (force || !cp || cp.lima_stale) {
        mark('lima', 'run');
        try { const n = await taskLima((m, p) => setTitle('Distritos de Lima', m, true, p)); mark('lima', n ? 'ok' : 'err', n ? n + ' distritos' : 'sin datos'); if (n) any = true; }
        catch (e) { mark('lima', 'err', e.message); }
      } else mark('lima', 'skip', 'al día');

      // 3) IPRESS oficiales (RENIPRESS).
      if (!on.includes('ipress')) mark('ipress', 'skip', 'no seleccionada');
      else if (force || !hp || hp.ipress_stale) {
        mark('ipress', 'run');
        try { const n = await taskRenipress({ lat, lng }, (m, p) => setTitle('IPRESS oficiales', m, true, p)); mark('ipress', 'ok', n + ' cerca'); any = true; }
        catch (e) { mark('ipress', 'err', e.message); }
      } else mark('ipress', 'skip', 'al día');

      // 4) Epidemiología MINSA.
      if (!on.includes('epi')) mark('epi', 'skip', 'no seleccionada');
      else if (force || !hp || hp.epidemio_stale) {
        mark('epi', 'run');
        try { const n = await taskEpidemio(hp && hp.departamento, (m, p) => setTitle('Epidemiología MINSA', m, true, p)); mark('epi', 'ok', n + ' enfermedades'); if (n) any = true; }
        catch (e) { mark('epi', 'err', e.message); }
      } else mark('epi', 'skip', 'al día');

      localStorage.setItem(LAST_KEY, String(Date.now()));
      if (any) notifyApp();
      setTitle('¡Listo!', 'Datos actualizados. El sistema se refresca solo — si estás en GeoMarket ya lo verás.', false, 100);
      setTimeout(collapse, 9000);
    } catch (e) {
      setTitle('No se pudo', (e.message || 'Error de red') + '. Suele ser momentáneo.');
    } finally { running = false; }
  }

  function collapse() { box.style.display = 'none'; }
  function expand() { box.style.display = 'block'; }
  function mount() {
    document.body.appendChild(box); renderTasks(); collapse();
    $('of-run').onclick = () => run(true); $('of-hide').onclick = collapse; $('of-x').onclick = collapse;
    // Sin botón flotante y SIN aparición automática: el panel solo se muestra
    // cuando TÚ lo pides con "🛰️ Sincronizar" (evento desde el app). El chequeo
    // semanal corre en segundo plano, invisible.
    window.addEventListener('gmkt:sync-request', (e) => {
      const tasks = e && e.detail && Array.isArray(e.detail.tasks) ? e.detail.tasks : null;
      if (tasks) { try { localStorage.setItem(TASKS_KEY, JSON.stringify(tasks)); } catch (er) { /* */ } }
      expand(); run(true, tasks);
    });
    const last = parseInt(localStorage.getItem(LAST_KEY) || '0', 10);
    if (Date.now() - last > AUTO_EVERY_MS) {
      LOG('Chequeo semanal en segundo plano (silencioso).');
      setTimeout(() => run(false), 4000); // silencioso: no expande el panel
    }
  }
  if (document.body) mount(); else window.addEventListener('DOMContentLoaded', mount);
})();
