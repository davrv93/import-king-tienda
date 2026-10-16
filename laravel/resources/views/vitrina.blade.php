{{-- Tienda de la Vitrina v3 (lienzo «Tienda Vitrina Web»): tarjetas compactas
     con «+» circular que se vuelve stepper, header con carrito (badge + total)
     y chip de ayuda, barra fija «Ir a pagar», panel con el Yape protagonista y
     ficha del producto al tocar el nombre. El pedido sale por WhatsApp en el
     formato que el bot de ventas ya entiende — mismo flujo probado. --}}
<!doctype html>
<html lang="es">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{{ $marca }} — tienda</title>
<style>
  :root { --navy:{{ $colorMarca ?? '#0d2340' }}; --verde:{{ $colorAccion ?? '#00a651' }}; --linea:#e4e9f0; --texto:#0f172a; --gris:#64748b; --yape:#7c3aed; }
  * { box-sizing: border-box; }
  html { height:100%; }
  body { margin:0; background:#f6f8fa; color:var(--texto); font-family:system-ui,-apple-system,"Segoe UI",sans-serif;
         min-height:100vh; display:flex; flex-direction:column; }
  main { flex:1; }
  button { cursor:pointer; font:inherit; border:0; background:none; padding:0; color:inherit; }
  header { background:var(--navy); padding:12px 16px 10px; position:sticky; top:0; z-index:30; overflow:hidden; }
  header .mota { position:absolute; border-radius:999px; background:#fff; opacity:.07; pointer-events:none;
                 animation:flota 9s ease-in-out infinite; }
  @keyframes flota { 0%,100% { transform:translateY(0) } 50% { transform:translateY(-14px) } }
  @media (prefers-reduced-motion:reduce) { header .mota { animation:none; } }
  .hfila { max-width:1180px; margin:0 auto; display:flex; align-items:center; gap:12px; }
  .logo { width:42px; height:42px; border-radius:999px; background:#fff; object-fit:cover; flex:none; }
  .hnom { min-width:0; flex:none; max-width:200px; }
  .hnom b { display:block; color:#fff; font-size:16px; letter-spacing:-.01em; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
  .hnom span { font-size:9.5px; color:#8fb0d8; font-weight:700; letter-spacing:.09em; text-transform:uppercase; display:block; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
  .busca { flex:1; min-width:90px; max-width:520px; display:flex; align-items:center; gap:8px; background:rgba(255,255,255,.11); border:1px solid rgba(255,255,255,.14); border-radius:999px; padding:8px 14px; }
  .busca input { flex:1; min-width:0; border:0; background:none; outline:none; color:#fff; font:inherit; font-size:13.5px; }
  .busca input::placeholder { color:#8fb0d8; }
  .ayuda { flex:none; display:inline-flex; align-items:center; gap:7px; border:1.5px solid rgba(255,255,255,.25); border-radius:999px; padding:7px 13px; color:#cfe0f5; font-size:12px; font-weight:700; text-decoration:none; }
  .hcarro { position:relative; flex:none; display:inline-flex; align-items:center; gap:8px; background:var(--verde); border-radius:999px; padding:8px 16px; color:#fff; font-size:13px; font-weight:800; }
  .hcarro .badge { position:absolute; top:-6px; right:-4px; background:#dc2626; color:#fff; font-size:10px; font-weight:800; border-radius:999px; min-width:18px; height:18px; display:flex; align-items:center; justify-content:center; border:2px solid var(--navy); }
  .cats { max-width:1180px; margin:10px auto 0; display:flex; gap:6px; overflow-x:auto; padding-bottom:2px; -webkit-overflow-scrolling:touch; }
  .cats button { flex:none; border:1px solid rgba(255,255,255,.22); color:#cfe0f5; font-size:11.5px; font-weight:600; border-radius:999px; padding:4px 13px; }
  .cats button.on { background:#fff; color:var(--navy); border-color:#fff; font-weight:800; }
  main { max-width:1180px; margin:0 auto; padding:16px 14px 130px; }
  .grid { display:grid; grid-template-columns:repeat(auto-fill, minmax(152px, 1fr)); gap:10px; }
  .prod { background:#fff; border:1px solid var(--linea); border-radius:12px; padding:10px; display:flex; flex-direction:column; gap:6px; position:relative;
          transition:transform .18s ease, box-shadow .18s ease; }
  @media (hover:hover) { .prod:hover { transform:translateY(-3px); box-shadow:0 10px 24px rgba(15,23,42,.10); } }
  /* Catálogo corto (≤4 sin filtro): tarjetas grandes que lucen el producto. */
  .grid.lucir { grid-template-columns:repeat(auto-fit, minmax(280px, 380px)); justify-content:center; gap:16px; }
  .grid.lucir .prod { padding:16px; border-radius:16px; gap:10px; }
  .grid.lucir .pimg { height:170px; border-radius:12px; }
  .grid.lucir .pimg svg { width:64px; height:64px; }
  .grid.lucir .pnom { font-size:16px; min-height:0; -webkit-line-clamp:3; line-clamp:3; }
  .grid.lucir .pp { font-size:21px; }
  .grid.lucir .pp s { font-size:12.5px; }
  .grid.lucir .mas1 { width:40px; height:40px; font-size:21px; }
  @media (prefers-reduced-motion:reduce) { .prod, .prod:hover { transition:none; transform:none; } }
  .prod.encarro { border:1.5px solid var(--verde); }
  .prod.agotado { opacity:.62; }
  .pimg { height:64px; border-radius:9px; display:flex; align-items:center; justify-content:center; overflow:hidden; position:relative; }
  .pimg img { width:100%; height:100%; object-fit:cover; }
  .btag { position:absolute; top:6px; left:6px; font-size:9.5px; font-weight:800; border-radius:999px; padding:2px 8px; z-index:1; }
  .pnom { font-size:11.5px; font-weight:700; line-height:1.3; min-height:30px; overflow:hidden; display:-webkit-box; -webkit-line-clamp:2; line-clamp:2; -webkit-box-orient:vertical; text-align:left; }
  .pfila { display:flex; align-items:center; gap:6px; margin-top:auto; }
  .pp { font-size:14px; font-weight:800; font-variant-numeric:tabular-nums; line-height:1.05; }
  .pp s { display:block; font-size:10px; color:#94a3b8; font-weight:600; }
  .pp .of { color:#dc2626; }
  .mas1 { width:28px; height:28px; border-radius:999px; background:var(--verde); color:#fff; font-size:16px; font-weight:800; display:flex; align-items:center; justify-content:center; flex:none; }
  .step { display:inline-flex; align-items:center; gap:8px; background:#eef6f1; border-radius:999px; padding:3px 9px; flex:none; }
  .step b { font-variant-numeric:tabular-nums; font-size:12.5px; }
  .step .menos { color:var(--navy); font-weight:800; font-size:14px; padding:0 2px; }
  .step .mas { color:var(--verde); font-weight:800; font-size:14px; padding:0 2px; }
  .agotag { font-size:10px; font-weight:800; color:var(--gris); border:1px solid #cbd5e1; border-radius:999px; padding:3px 9px; }
  .vermas { grid-column:1/-1; border:1.5px solid var(--navy); background:#fff; color:var(--navy); font-weight:800; font-size:13px; border-radius:10px; padding:11px; }
  .vacio { grid-column:1/-1; text-align:center; color:var(--gris); font-size:13px; padding:30px 10px; }
  footer { background:var(--navy); color:#cfe0f5; padding:22px 16px 120px; font-size:12.5px; }
  footer .f { max-width:1180px; margin:0 auto; display:grid; gap:6px; }
  footer a { color:#7ee2a8; text-decoration:none; font-weight:700; }
  footer .mini { color:#8fb0d8; font-size:10.5px; margin-top:8px; }
  /* barra inferior fija */
  .barra { position:fixed; left:0; right:0; bottom:0; z-index:40; padding:10px 14px calc(10px + env(safe-area-inset-bottom)); display:none; }
  .barra.v { display:block; }
  .bint { max-width:1180px; margin:0 auto; background:var(--navy); border-radius:16px; padding:11px 15px; display:flex; align-items:center; gap:11px; box-shadow:0 10px 28px rgba(13,35,64,.35); }
  .bint .ic { position:relative; flex:none; }
  .bint .badge { position:absolute; top:-7px; right:-7px; background:#dc2626; color:#fff; font-size:9.5px; font-weight:800; border-radius:999px; min-width:16px; height:16px; display:flex; align-items:center; justify-content:center; }
  .bint .res { flex:1; min-width:0; color:#cfe0f5; font-size:12px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
  .bint .tot { color:#fff; font-size:15px; font-weight:800; font-variant-numeric:tabular-nums; flex:none; }
  .irpagar { background:var(--verde); color:#fff; border-radius:11px; padding:10px 20px; font-size:13.5px; font-weight:800; flex:none; }
  /* panel */
  .panel { position:fixed; inset:0; z-index:50; display:none; }
  .panel.v { display:block; }
  .fondo { position:absolute; inset:0; background:rgba(13,35,64,.5); }
  .caja { position:absolute; right:0; top:0; bottom:0; width:min(430px, 96vw); background:#fff; display:flex; flex-direction:column; }
  .caja h2 { margin:0; padding:15px 18px; font-size:15px; border-bottom:1px solid var(--linea); display:flex; justify-content:space-between; align-items:center; }
  .caja h2 button { font-size:16px; color:#94a3b8; font-weight:700; }
  .lineas { flex:1; overflow:auto; padding:6px 18px; }
  .linea { display:flex; align-items:center; gap:10px; padding:10px 0; border-bottom:1px solid #eef2f7; font-size:12.5px; }
  .linea .ln { flex:1; font-weight:600; min-width:0; }
  .linea .lt { min-width:58px; text-align:right; font-weight:800; font-variant-numeric:tabular-nums; }
  .cpie { border-top:1px solid var(--linea); padding:12px 18px 16px; display:grid; gap:10px; max-height:62vh; overflow:auto; }
  .tot2 { display:flex; justify-content:space-between; font-size:16px; font-weight:800; font-variant-numeric:tabular-nums; }
  .yapebox { border:1.5px solid var(--yape); background:#f7f3ff; border-radius:14px; padding:12px 14px; }
  .yfila { display:flex; align-items:center; gap:9px; font-size:12.5px; }
  .ynum { display:flex; align-items:center; gap:10px; margin:7px 0 2px 31px; }
  .ynum b { font-size:20px; letter-spacing:.04em; font-variant-numeric:tabular-nums; }
  .copiar { font-size:10.5px; font-weight:800; color:var(--yape); border:1.5px solid var(--yape); border-radius:999px; padding:2px 9px; }
  .ysub { margin-left:31px; font-size:11px; color:var(--gris); }
  .paso { display:flex; gap:9px; font-size:12px; color:#475569; line-height:1.5; }
  .paso b { color:var(--texto); }
  .npaso { flex:none; width:22px; height:22px; border-radius:999px; background:var(--navy); color:#fff; font-size:12px; font-weight:800; display:flex; align-items:center; justify-content:center; margin-top:1px; }
  .npaso.y { background:var(--yape); }
  .irwa { border-radius:13px; background:var(--verde); color:#fff; font-weight:800; font-size:14.5px; padding:14px; text-align:center; text-decoration:none; display:block; }
  .duda { display:flex; align-items:center; justify-content:center; gap:7px; font-size:12px; font-weight:700; color:#067a6f; text-decoration:none; }
  /* ficha */
  .ficha { position:fixed; inset:0; z-index:60; display:none; align-items:center; justify-content:center; padding:18px; }
  .ficha.v { display:flex; }
  .fcaja { position:relative; background:#fff; border-radius:16px; padding:18px; width:min(360px, 94vw); box-shadow:0 18px 50px rgba(13,35,64,.3); display:grid; gap:8px; }
  .fcaja h3 { margin:0; font-size:14.5px; line-height:1.35; padding-right:26px; }
  .fx { position:absolute; top:12px; right:14px; color:#94a3b8; font-weight:700; font-size:15px; }
  .fdato { display:flex; gap:8px; font-size:12.5px; }
  .fdato span:first-child { color:var(--gris); min-width:92px; }
</style>
</head>
<body>
<header>
  <span class="mota" style="width:70px;height:70px;left:18%;top:-22px"></span>
  <span class="mota" style="width:34px;height:34px;left:58%;bottom:-10px;animation-delay:-3s"></span>
  <span class="mota" style="width:22px;height:22px;right:26%;top:8px;animation-delay:-6s"></span>
  <div class="hfila">
    @if($logo)<img class="logo" src="{{ $logo }}" alt="Logo">@endif
    <div class="hnom"><b>{{ $marca }}</b><span>{{ $lema }}</span></div>
    <div class="busca">
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#8fb0d8" stroke-width="2.4" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>
      <input id="q" placeholder="Buscar producto…" autocomplete="off">
    </div>
    @if($numeroPedidos)
    <a class="ayuda" href="https://wa.me/{{ $numeroPedidos }}?text={{ urlencode('Hola, tengo una consulta sobre la tienda 🙂') }}" target="_blank" rel="noopener">
      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="#7ee2a8" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 11.5a8.5 8.5 0 0 1-12.4 7.5L3 21l2-5.6A8.5 8.5 0 1 1 21 11.5z"/></svg>
      ¿Ayuda?
    </a>
    @endif
    <button class="hcarro" id="hcarro" aria-label="Abrir el pedido">
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><circle cx="9" cy="20" r="1.4"/><circle cx="17" cy="20" r="1.4"/><path d="M3 4h2l2.5 12h10L20 8H6"/></svg>
      <span>S/ <span id="hT">0.00</span></span>
      <span class="badge" id="hN" hidden>0</span>
    </button>
  </div>
  <div class="cats" id="cats"></div>
</header>

<main><div class="grid" id="grid"></div></main>

<footer>
  <div class="f">
    <b style="color:#fff;font-size:14px">{{ $marca }}</b>
    @if($direccion)<span>📍 {{ $direccion }} — <a href="https://maps.google.com/?q={{ urlencode($direccion) }}" target="_blank" rel="noopener">cómo llegar</a></span>@endif
    @if($horario)<span>🕐 {{ $horario }}</span>@endif
    @if($delivery)<span>🛵 Delivery: {{ $delivery }}</span>@endif
    @if($numeroPedidos)<span>💬 Pedidos y consultas: <a href="https://wa.me/{{ $numeroPedidos }}">+{{ $numeroPedidos }}</a></span>@endif
    <span class="mini">Precios y stock del día, conectados a {{ ($rubro ?? 'botica') === 'tienda' ? 'la tienda' : 'la botica' }} · {{ $marca }} · PjgFactSalud.</span>
  </div>
</footer>

<!-- Barra inferior fija: el camino al pago siempre visible -->
<div class="barra" id="barra">
  <div class="bint">
    <span class="ic">
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="9" cy="20" r="1.4"/><circle cx="17" cy="20" r="1.4"/><path d="M3 4h2l2.5 12h10L20 8H6"/></svg>
      <span class="badge" id="bN">0</span>
    </span>
    <span class="res" id="bRes"></span>
    <b class="tot">S/ <span id="bT">0.00</span></b>
    <button class="irpagar" id="irpagar">Ir a pagar →</button>
  </div>
</div>

<!-- Panel: tu pedido → pago -->
<div class="panel" id="panel">
  <div class="fondo" id="cerrar1"></div>
  <div class="caja">
    <h2>Tu pedido <button id="cerrar2" aria-label="Cerrar">✕</button></h2>
    <div class="lineas" id="lineas"></div>
    <div class="cpie">
      <div class="tot2"><span>Total</span><span>S/ <span id="tot">0.00</span></span></div>
      @if($yape)
      <div class="yapebox">
        <div class="yfila"><span class="npaso y">1</span><span>Yapea <b id="yTot">el total</b> al</span></div>
        <div class="ynum"><b>{{ trim(chunk_split($yape, 3, ' ')) }}</b><button class="copiar" id="copiarYape" data-n="{{ $yape }}">Copiar</button></div>
        <span class="ysub">@if($yapeNombre)a nombre de <b>{{ $yapeNombre }}</b> · @endif guarda tu captura</span>
      </div>
      <div class="paso"><span class="npaso">2</span><span>Toca <b>«Enviar pedido»</b>: se abre WhatsApp con tu lista <b>ya escrita</b> — envíala y <b>adjunta la captura</b> del Yape.</span></div>
      <div class="paso"><span class="npaso">3</span><span>{{ $botActivo ? 'El asistente confirma tu pago, te pregunta delivery o recojo, y te envía tu comprobante. Listo.' : (($rubro ?? 'botica') === 'tienda' ? 'La tienda' : 'La botica') . ' confirma tu pago y coordina la entrega por el mismo chat.' }}</span></div>
      @else
      <div class="paso"><span class="npaso">1</span><span>Toca <b>«Enviar pedido»</b>: tu lista se abre en WhatsApp ya escrita. {{ ($rubro ?? 'botica') === 'tienda' ? 'La tienda' : 'La botica' }} te indicará cómo pagar.</span></div>
      @endif
      <a class="irwa" id="irwa" href="#" target="_blank" rel="noopener">Enviar pedido por WhatsApp</a>
      @if($numeroPedidos)
      <a class="duda" href="https://wa.me/{{ $numeroPedidos }}?text={{ urlencode('Hola, tengo una duda con mi pedido 🙂') }}" target="_blank" rel="noopener">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#067a6f" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 11.5a8.5 8.5 0 0 1-12.4 7.5L3 21l2-5.6A8.5 8.5 0 1 1 21 11.5z"/></svg>
        ¿Dudas? Escríbenos por WhatsApp
      </a>
      @endif
    </div>
  </div>
</div>

<!-- Ficha del producto -->
<div class="ficha" id="ficha">
  <div class="fondo" id="fcerrar1"></div>
  <div class="fcaja" id="fcaja"></div>
</div>

<script>
(function () {
  var D = {!! $datosJson !!};
  var carrito = {};
  var estado = { f: '', cat: '', page: 1, cargando: false };
  var $ = function (id) { return document.getElementById(id); };
  var soles = function (v) { return (Math.round(v * 100) / 100).toFixed(2); };
  var catNombre = {};
  (D.cats || []).forEach(function (c) { catNombre[c.id] = c.n; });

  // Placeholder: tinte suave + icono lineal rotando por categoría — nada de cruces gigantes.
  var TINTES = ['#eef6f1', '#eef3fb', '#fdf2ee', '#f6f0fb', '#fbf6ea', '#eef7f7'];
  var TRAZOS = ['#9db8aa', '#93a8c9', '#c8a291', '#ab96c9', '#c9b184', '#8db8b8'];
  var ICONOS = [
    '<rect x="6" y="3" width="12" height="18" rx="3"/><path d="M6 9h12" stroke-linecap="round"/>',
    '<circle cx="12" cy="12" r="8"/><path d="M8 12h8" stroke-linecap="round"/>',
    '<path d="M9 3h6v5l3 9a2 2 0 0 1-2 3H8a2 2 0 0 1-2-3l3-9z"/>',
    '<rect x="4" y="7" width="16" height="13" rx="3"/><path d="M9 7V5a3 3 0 0 1 6 0v2" stroke-linecap="round"/>'
  ];
  function placeholder(p) {
    var k = Math.abs((p.cat || p.id || 0)) % TINTES.length;
    var ic = ICONOS[Math.abs((p.cat || p.id || 0)) % ICONOS.length];
    return '<div style="position:absolute;inset:0;background:' + TINTES[k] + ';display:flex;align-items:center;justify-content:center">'
      + '<svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="' + TRAZOS[k] + '" stroke-width="1.6">' + ic + '</svg></div>';
  }

  function pintaCats() {
    var h = '<button class="' + (estado.cat === '' ? 'on' : '') + '" data-c="">Todo</button>';
    (D.cats || []).forEach(function (c) {
      h += '<button class="' + (String(estado.cat) === String(c.id) ? 'on' : '') + '" data-c="' + c.id + '">' + c.n + '</button>';
    });
    $('cats').innerHTML = h;
  }

  function tarjeta(p) {
    var enCarro = carrito[p.id];
    var sinStock = !(p.s > 0);
    var conOferta = p.o != null && p.o !== '';
    var precio = conOferta
      ? '<s>S/ ' + soles(p.p) + '</s><span class="of">S/ ' + soles(p.o) + '</span>'
      : 'S/ ' + soles(p.p);
    var badge = '';
    if (conOferta && !sinStock) badge = '<span class="btag" style="background:#dc2626;color:#fff">OFERTA</span>';
    else if (!sinStock && p.s <= 5) badge = '<span class="btag" style="background:#fff7e6;color:#c2780a">Quedan ' + p.s + '</span>';
    return '<div class="prod' + (sinStock ? ' agotado' : '') + (enCarro ? ' encarro' : '') + '" data-id="' + p.id + '">'
      + '<div class="pimg">' + (p.img ? '<img loading="lazy" src="' + p.img + '" alt="">' : placeholder(p)) + badge + '</div>'
      + '<button class="pnom" data-ficha="' + p.id + '" title="Ver detalle">' + p.n + '</button>'
      + '<div class="pfila"><span class="pp">' + precio + '</span><span style="flex:1"></span>'
      + (sinStock
        ? '<span class="agotag">Agotado</span>'
        : (enCarro
          ? '<span class="step"><button class="menos">−</button><b>' + enCarro.q + '</b><button class="mas">＋</button></span>'
          : '<button class="mas1" aria-label="Agregar">＋</button>'))
      + '</div></div>';
  }

  function pintaGrid(items, agrega) {
    var g = $('grid');
    // Con pocos productos y sin filtro, la grilla los LUCE en grande.
    var lucir = !agrega && !estado.f && !estado.cat && items.length > 0 && items.length <= 4;
    g.classList.toggle('lucir', lucir);
    var h = items.map(tarjeta).join('');
    if (!agrega) { D.vistos = []; g.innerHTML = h || '<div class="vacio">Nada por aquí con ese filtro. Prueba otra búsqueda.</div>'; }
    else { var vm = $('vermas'); if (vm) vm.remove(); g.insertAdjacentHTML('beforeend', h); }
    if (items.length >= 24) g.insertAdjacentHTML('beforeend', '<button class="vermas" id="vermas">Ver más productos</button>');
    D.vistos = (D.vistos || []).concat(items);
  }

  function buscar(agrega) {
    if (estado.cargando) return;
    estado.cargando = true;
    fetch(D.base + '/buscar?f=' + encodeURIComponent(estado.f) + '&cat=' + estado.cat + '&page=' + estado.page)
      .then(function (r) { return r.json(); })
      .then(function (j) { pintaGrid(j.items || [], agrega); })
      .catch(function () {});
    setTimeout(function () { estado.cargando = false; }, 400);
  }

  function resumen(ids) {
    return ids.slice(0, 2).map(function (id) { return carrito[id].n.split(' ').slice(0, 2).join(' ') + ' ×' + carrito[id].q; }).join(' · ')
      + (ids.length > 2 ? ' · +' + (ids.length - 2) + ' más' : '');
  }

  function pintaCarrito() {
    var ids = Object.keys(carrito);
    var n = 0, t = 0, h = '';
    ids.forEach(function (id) {
      var c = carrito[id]; n += c.q; t += c.q * c.pu;
      h += '<div class="linea"><span class="ln">' + c.n + '</span>'
        + '<span class="step"><button class="menos" data-id="' + id + '">−</button><b>' + c.q + '</b><button class="mas" data-id="' + id + '">＋</button></span>'
        + '<span class="lt">S/ ' + soles(c.q * c.pu) + '</span></div>';
    });
    $('lineas').innerHTML = h || '<p style="color:#64748b;font-size:13px;padding:10px 0">Tu pedido está vacío.</p>';
    $('tot').textContent = soles(t);
    var yt = $('yTot'); if (yt) yt.textContent = 'S/ ' + soles(t);
    $('hT').textContent = soles(t);
    $('hN').textContent = n; $('hN').hidden = n === 0;
    $('bT').textContent = soles(t); $('bN').textContent = n;
    $('bRes').textContent = n ? (n + (n === 1 ? ' producto' : ' productos') + ' · ' + resumen(ids)) : '';
    $('barra').classList.toggle('v', n > 0);
    // El mensaje SIEMPRE es amable y completo: saludo, lista, total y «ya hice
    // el pago». Con el bot activo, el clic lo reemplaza por el código WA-N.
    var texto = 'Hola 👋 Mi pedido es:\n'
      + ids.map(function (id) { return carrito[id].q + ' ' + carrito[id].n; }).join('\n')
      + '\nTotal: S/ ' + soles(t) + '\nYa hice el pago. ✅';
    $('irwa').href = 'https://wa.me/' + D.numero + '?text=' + encodeURIComponent(texto);
  }

  function cambia(id, delta, prod) {
    var c = carrito[id];
    if (!c && delta > 0 && prod) carrito[id] = { n: prod.n, pu: prod.o != null && prod.o !== '' ? prod.o : prod.p, q: 1 };
    else if (c) { c.q += delta; if (c.q <= 0) delete carrito[id]; }
    pintaCarrito();
    var card = document.querySelector('.prod[data-id="' + id + '"]');
    var p = (D.vistos || []).filter(function (x) { return String(x.id) === String(id); })[0];
    if (card && p) card.outerHTML = tarjeta(p);
  }

  function abreFicha(id) {
    var p = (D.vistos || []).filter(function (x) { return String(x.id) === String(id); })[0];
    if (!p) return;
    var stock = p.s > 0 ? (p.s <= 5 ? 'Quedan ' + p.s : 'Disponible') : 'Agotado';
    $('fcaja').innerHTML = '<button class="fx" id="fcerrar2">✕</button><h3>' + p.n + '</h3>'
      + (p.g ? '<div class="fdato"><span>Genérico</span><b>' + p.g + '</b></div>' : '')
      + (p.pr ? '<div class="fdato"><span>Presentación</span><b>' + p.pr + '</b></div>' : '')
      + '<div class="fdato"><span>Precio</span><b>' + (p.o != null && p.o !== '' ? 'S/ ' + soles(p.o) + ' <s style="color:#94a3b8;font-weight:600">S/ ' + soles(p.p) + '</s>' : 'S/ ' + soles(p.p)) + '</b></div>'
      + '<div class="fdato"><span>Stock</span><b style="color:' + (p.s > 0 ? (p.s <= 5 ? '#c2780a' : '#00a651') : '#64748b') + '">' + stock + '</b></div>'
      + (p.cat && catNombre[p.cat] ? '<div class="fdato"><span>Categoría</span><b>' + catNombre[p.cat] + '</b></div>' : '')
      + (p.s > 0 ? '<button class="irwa" style="margin-top:6px" data-agrega="' + p.id + '">Agregar al pedido</button>' : '');
    $('ficha').classList.add('v');
  }

  document.addEventListener('click', function (e) {
    var b = e.target.closest('button'); if (!b) return;
    if (b.id === 'hcarro' || b.id === 'irpagar') { $('panel').classList.add('v'); return; }
    if (b.id === 'cerrar2') { $('panel').classList.remove('v'); return; }
    if (b.id === 'fcerrar2') { $('ficha').classList.remove('v'); return; }
    if (b.id === 'vermas') { estado.page += 1; buscar(true); return; }
    if (b.id === 'copiarYape') {
      var num = b.getAttribute('data-n');
      try { navigator.clipboard.writeText(num); b.textContent = '¡Copiado!'; setTimeout(function () { b.textContent = 'Copiar'; }, 1600); }
      catch (err) { b.textContent = num; }
      return;
    }
    if (b.parentElement && b.parentElement.id === 'cats') {
      estado.cat = b.getAttribute('data-c'); estado.page = 1; pintaCats(); buscar(false); return;
    }
    var fid = b.getAttribute('data-ficha');
    if (fid) { abreFicha(fid); return; }
    var aid = b.getAttribute('data-agrega');
    if (aid) {
      var pa = (D.vistos || []).filter(function (x) { return String(x.id) === String(aid); })[0];
      cambia(aid, 1, pa); $('ficha').classList.remove('v'); return;
    }
    var card = b.closest('.prod');
    var id = b.getAttribute('data-id') || (card && card.getAttribute('data-id'));
    if (!id) return;
    var p = (D.vistos || []).filter(function (x) { return String(x.id) === String(id); })[0];
    if (b.classList.contains('mas1') || b.classList.contains('mas')) cambia(id, 1, p);
    else if (b.classList.contains('menos')) cambia(id, -1, p);
  });
  $('irwa').addEventListener('click', function (e) {
    var ids = Object.keys(carrito);
    if (!ids.length) return;
    e.preventDefault();
    var btn = $('irwa'); btn.textContent = 'Creando tu pedido…';
    fetch(D.base + '/pedido', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ items: ids.map(function (id) { return { id: Number(id), q: carrito[id].q }; }) })
    }).then(function (r) { if (!r.ok) throw 0; return r.json(); })
      .then(function (j) {
        window.open('https://wa.me/' + D.numero + '?text=' + encodeURIComponent(j.mensaje), '_blank');
      })
      .catch(function () {
        // Honesto y sin fricción: si el código no se pudo crear, va la lista.
        window.open($('irwa').href, '_blank');
      })
      .finally(function () { btn.textContent = 'Enviar pedido por WhatsApp'; });
  });
  $('cerrar1').addEventListener('click', function () { $('panel').classList.remove('v'); });
  $('fcerrar1').addEventListener('click', function () { $('ficha').classList.remove('v'); });

  var timer = null;
  $('q').addEventListener('input', function (e) {
    clearTimeout(timer);
    timer = setTimeout(function () { estado.f = e.target.value; estado.page = 1; buscar(false); }, 350);
  });

  D.vistos = [];
  pintaCats();
  pintaGrid(D.inicial || [], false);
  pintaCarrito();
})();
</script>
</body>
</html>
