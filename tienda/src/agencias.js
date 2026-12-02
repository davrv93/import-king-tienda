// ═══════════════════════════════════════════════════════════════════════════
// AGENCIA SHALOM DEL CHECKOUT — el cliente busca su ciudad (o usa su ubicación),
// ve las sedes en el mapa y escoge la que le queda cerca. El pedido llega con
// la sede exacta: nombre, dirección y punto en el mapa.
//
// Las sedes las busca el servidor en Google Places (TiendaController@agencias):
// la clave de Google no llega al navegador y el mapa es una imagen que arma el
// servidor. Si el buscador no está disponible, o la sede no aparece, el
// cliente la escribe a mano, como antes.
// ═══════════════════════════════════════════════════════════════════════════

import { API, api, esc } from './api.js';

// «LUNES A SÁBADOS · 08:00 AM A 08:00 PM · DOMINGOS · …» → «Lunes a sábados · 08:00 am a 08:00 pm · …»
const horario = (h) => { const t = String(h || '').toLowerCase().trim(); return t ? t[0].toUpperCase() + t.slice(1) : ''; };
const km = (n) => (n < 1 ? `a ${Math.round(n * 1000)} m` : `a ${Number(n).toLocaleString('es-PE', { maximumFractionDigits: 1 })} km`);

export function agenciasHTML(previo = {}) {
  return `
    <div class="ag" data-ag>
      <div class="ag-elegida" data-ag-elegida hidden></div>
      <div class="ag-buscador" data-ag-buscador>
        <label class="ag-buscar">¿En qué ciudad recoges tu pedido?
          <span class="ag-fila">
            <input type="search" data-ag-q maxlength="80" placeholder="Ej.: Tarapoto, Cayma, Chiclayo" autocomplete="address-level2" enterkeyhint="search" />
            <button type="button" class="ag-btn" data-ag-buscar>Buscar</button>
          </span>
        </label>
        <button type="button" class="ag-cerca" data-ag-cerca>
          <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><circle cx="12" cy="12" r="3.2" fill="currentColor"/><circle cx="12" cy="12" r="7.5" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M12 1.5v3M12 19.5v3M1.5 12h3M19.5 12h3" stroke="currentColor" stroke-width="1.4"/></svg>
          Usar mi ubicación
        </button>
        <p class="ag-estado" data-ag-estado role="status" aria-live="polite" hidden></p>
        <div class="ag-resultado" data-ag-resultado hidden>
          <p class="ag-titulo" data-ag-titulo></p>
          <figure class="ag-mapa"><img data-ag-mapa alt="" loading="lazy" decoding="async" /></figure>
          <ul class="ag-lista" data-ag-lista></ul>
          <small class="ag-fuente" data-ag-fuente hidden>Ubicaciones según Google Maps: confirma la dirección de tu agencia.</small>
        </div>
        <button type="button" class="ag-enlace" data-ag-manual>¿No aparece tu agencia? Escríbela</button>
      </div>
      <label class="agencia-otra" data-ag-manual-campo hidden>Oficina Shalom de destino
        <input name="agencia_texto" maxlength="160" placeholder="Ejemplo: Shalom Arequipa, Cercado" value="${esc(previo.agencia && !previo.sede ? previo.agencia : '')}" />
      </label>
    </div>`;
}

/**
 * Monta el buscador dentro de `raiz` (el bloque que dejó agenciasHTML).
 * Devuelve { valor() → { sede, agencia }, error(msg) }.
 */
export function montarAgencias(raiz, previo = {}) {
  const $ = (s) => raiz.querySelector(s);
  const q = $('[data-ag-q]');
  const estado = $('[data-ag-estado]');
  const resultado = $('[data-ag-resultado]');
  const lista = $('[data-ag-lista]');
  const mapa = $('[data-ag-mapa]');
  const elegida = $('[data-ag-elegida]');
  const buscador = $('[data-ag-buscador]');
  const manual = $('[data-ag-manual-campo]');
  let ultimo = null;          // última respuesta del servidor
  let sede = previo.sede && previo.sede.nombre ? previo.sede : null;
  let pidiendo = 0;

  const decir = (txt, mal = false) => {
    estado.hidden = !txt;
    estado.textContent = txt || '';
    estado.classList.toggle('mal', mal);
  };
  const limpiarError = () => raiz.classList.remove('mal');
  const urlMapa = (sel) => (ultimo?.mapa ? `${API}${ultimo.mapa}${sel != null ? `&sel=${sel}` : ''}` : '');

  const pintarLista = () => {
    const ags = ultimo?.agencias || [];
    resultado.hidden = false;
    $('[data-ag-titulo]').textContent = ags.length
      ? `${ags.length} ${ags.length === 1 ? 'agencia' : 'agencias'} · ${ultimo.centro.etiqueta}`
      : `No encontramos agencias Shalom cerca de ${ultimo.centro.etiqueta}.`;
    // Sin el catálogo oficial la lista sale de Google Maps, que a veces trae locales que no son de Shalom.
    $('[data-ag-fuente]').hidden = !ags.length || ultimo.fuente !== 'google';
    mapa.src = urlMapa(null);
    mapa.alt = ags.length ? `Mapa con ${ags.length} agencias Shalom numeradas como en la lista` : 'Mapa de la zona buscada';
    lista.innerHTML = ags.map((a, i) => `
      <li><button type="button" class="ag-item" data-i="${i}">
        <span class="ag-n" aria-hidden="true">${esc(a.n)}</span>
        <span class="ag-txt"><b>${esc(a.nombre)}</b>${a.direccion ? `<small>${esc(a.direccion)}</small>` : ''}${a.referencia ? `<small>Ref.: ${esc(a.referencia)}</small>` : ''}${a.horario ? `<small class="ag-hora">${esc(horario(a.horario))}</small>` : ''}</span>
        <span class="ag-km">${km(a.km)}</span>
      </button></li>`).join('');
    if (!ags.length) manual.hidden = false;
  };

  const pintarElegida = () => {
    const i = ultimo?.agencias?.findIndex((a) => a.id === sede?.id) ?? -1;
    elegida.hidden = !sede;
    buscador.hidden = !!sede;
    if (!sede) return;
    manual.hidden = true;
    elegida.innerHTML = `
      ${i >= 0 ? `<figure class="ag-mapa"><img src="${esc(urlMapa(i))}" alt="Mapa con la agencia escogida marcada en rojo" decoding="async" /></figure>` : ''}
      <div class="ag-card">
        <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M12 21s-7-6.1-7-11.2A7 7 0 0 1 19 9.8C19 14.9 12 21 12 21z" fill="none" stroke="currentColor" stroke-width="1.4"/><circle cx="12" cy="9.8" r="2.4" fill="currentColor"/></svg>
        <span class="ag-txt"><span class="ag-etq">Tu agencia Shalom</span><b>${esc(sede.nombre)}</b>${sede.direccion ? `<small>${esc(sede.direccion)}</small>` : ''}${sede.referencia ? `<small>Ref.: ${esc(sede.referencia)}</small>` : ''}${sede.horario ? `<small class="ag-hora">${esc(horario(sede.horario))}</small>` : ''}</span>
        <button type="button" class="ag-enlace" data-ag-cambiar>Cambiar</button>
      </div>`;
    elegida.querySelector('[data-ag-cambiar]').onclick = () => {
      sede = null;
      pintarElegida();
      if (ultimo) pintarLista();
      q.focus();
    };
  };

  async function buscar(params) {
    const n = ++pidiendo;
    limpiarError();
    decir('Buscando agencias…');
    try {
      const r = await api.agencias(params);
      if (n !== pidiendo) return;
      ultimo = r;
      decir('');
      pintarLista();
    } catch (e) {
      if (n !== pidiendo) return;
      decir(e.message, true);
      // Sin buscador (sin clave, tope del día, Google caído): queda escribirla a mano.
      if (e.data?.sin_buscador || e.status === 503 || e.status === 404) manual.hidden = false;
    }
  }

  const buscarTexto = () => {
    const t = q.value.trim();
    if (t.length < 3) { decir('Escribe tu ciudad o distrito.', true); q.focus(); return; }
    buscar({ q: t });
  };
  $('[data-ag-buscar]').onclick = buscarTexto;
  // Enter dentro del formulario lo enviaría: aquí solo busca.
  q.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); buscarTexto(); } });

  $('[data-ag-cerca]').onclick = () => {
    if (!navigator.geolocation) { decir('Tu navegador no comparte la ubicación. Escribe tu ciudad.', true); return; }
    decir('Leyendo tu ubicación…');
    navigator.geolocation.getCurrentPosition(
      (p) => buscar({ lat: p.coords.latitude.toFixed(5), lng: p.coords.longitude.toFixed(5) }),
      () => decir('No pudimos leer tu ubicación. Escribe tu ciudad.', true),
      { enableHighAccuracy: false, timeout: 12000, maximumAge: 300000 },
    );
  };

  lista.addEventListener('click', (e) => {
    const b = e.target.closest('.ag-item');
    if (!b) return;
    const a = ultimo.agencias[Number(b.dataset.i)];
    sede = { id: a.id, nombre: a.nombre, direccion: a.direccion, referencia: a.referencia || '', horario: a.horario || '', lat: a.lat, lng: a.lng, ciudad: ultimo.centro.etiqueta };
    limpiarError();
    pintarElegida();
    raiz.scrollIntoView?.({ block: 'start', behavior: 'smooth' });
  });

  $('[data-ag-manual]').onclick = () => {
    manual.hidden = false;
    manual.querySelector('input').focus();
  };
  manual.querySelector('input').addEventListener('input', limpiarError);

  if (previo.agencia && !sede) manual.hidden = false;
  pintarElegida();

  return {
    valor() {
      const texto = manual.hidden ? '' : manual.querySelector('input').value.trim();
      return sede ? { sede, agencia: '' } : { sede: null, agencia: texto };
    },
    error(msg) {
      raiz.classList.add('mal');
      if (!sede) decir(msg || 'Escoge tu agencia Shalom o escríbela.', true);
    },
  };
}
