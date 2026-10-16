{{-- Seguimiento PÚBLICO del lote de lavandería: el link firmado que viaja por
     WhatsApp. Branding de la empresa (color + logo), stepper animado del
     estado y auto-refresco suave cada 25 s. Sin login, solo lectura. --}}
<!doctype html>
<html lang="es">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{{ $lote->codigo }} · {{ $marca }}</title>
<style>
  :root { --c: {{ $color }}; }
  * { box-sizing: border-box; }
  body { margin: 0; background: #f4f7f9; color: #0f172a; font-family: system-ui, -apple-system, "Segoe UI", sans-serif;
         min-height: 100vh; display: flex; flex-direction: column; }
  header { background: var(--c); color: #fff; padding: 18px 16px 46px; text-align: center; position: relative; }
  header::after { content: ''; position: absolute; left: 0; right: 0; bottom: -1px; height: 26px;
                  background: #f4f7f9; border-radius: 100% 100% 0 0; }
  .logo { width: 52px; height: 52px; border-radius: 999px; background: #fff; object-fit: cover; margin-bottom: 6px; }
  h1 { margin: 0; font-size: 18px; font-weight: 800; }
  .cod { font-size: 26px; font-weight: 800; letter-spacing: .04em; margin-top: 4px; }
  main { flex: 1; max-width: 480px; width: 100%; margin: 0 auto; padding: 6px 16px 32px; }
  .card { background: #fff; border: 1px solid #e2e8f0; border-radius: 16px; padding: 18px; margin-top: 14px;
          box-shadow: 0 6px 20px rgba(15,23,42,.05); animation: sube .5s ease both; }
  @keyframes sube { from { opacity: 0; transform: translateY(14px); } to { opacity: 1; transform: none; } }
  .pasos { display: flex; align-items: flex-start; }
  .paso { flex: 1; text-align: center; position: relative; }
  .paso::before { content: ''; position: absolute; top: 17px; left: -50%; width: 100%; height: 4px; background: #e2e8f0; }
  .paso:first-child::before { display: none; }
  .paso.on::before { background: var(--c); }
  .bola { width: 34px; height: 34px; border-radius: 999px; background: #e2e8f0; display: inline-flex;
          align-items: center; justify-content: center; font-size: 15px; position: relative; z-index: 1;
          transition: transform .3s ease; }
  .paso.on .bola { background: var(--c); }
  .paso.actual .bola { transform: scale(1.22); box-shadow: 0 0 0 6px color-mix(in srgb, var(--c) 18%, transparent); animation: late 1.8s ease-in-out infinite; }
  @keyframes late { 50% { box-shadow: 0 0 0 10px color-mix(in srgb, var(--c) 10%, transparent); } }
  .paso span { display: block; font-size: 10.5px; font-weight: 700; color: #94a3b8; margin-top: 6px; }
  .paso.on span { color: #0f172a; }
  .fila { display: flex; align-items: center; gap: 9px; padding: 8px 0; border-bottom: 1px solid #f1f5f9; font-size: 13.5px; }
  .fila:last-child { border-bottom: 0; }
  .est { margin-left: auto; font-size: 10.5px; font-weight: 800; border-radius: 999px; padding: 3px 9px; }
  footer { text-align: center; font-size: 11.5px; color: #94a3b8; padding: 14px; }
  @media (prefers-reduced-motion: reduce) { .card, .paso.actual .bola { animation: none; } }
</style>
</head>
<body>
@php
  $orden = ['recibido' => 0, 'proceso' => 1, 'listo' => 2, 'entregado' => 3];
  $idx = $orden[$lote->estado] ?? 0;
  $defs = [['📥', 'Recibido'], ['🫧', 'En proceso'], ['🎽', 'Listo'], ['📦', 'Entregado']];
  $tintes = ['recibido' => ['#f1f5f9', '#64748b'], 'proceso' => ['#e0f2fe', '#0369a1'], 'listo' => ['#dcfce7', '#15803d'], 'entregado' => ['#f3e8ff', '#7c3aed']];
@endphp
<header>
  @if($logo)<img class="logo" src="{{ $logo }}" alt="">@endif
  <h1>{{ $marca }}</h1>
  <div class="cod">{{ $lote->codigo }}</div>
</header>
<main>
  <div class="card">
    <div class="pasos">
      @foreach($defs as $i => [$ic, $tx])
        <div class="paso {{ $i <= $idx ? 'on' : '' }} {{ $i === $idx ? 'actual' : '' }}">
          <span class="bola">{{ $ic }}</span><span>{{ $tx }}</span>
        </div>
      @endforeach
    </div>
    @if($lote->promesa_at && $lote->estado !== 'entregado')
      <p style="text-align:center; font-size:13px; color:#64748b; margin:16px 0 0;">
        Entrega estimada: <b style="color:#0f172a">{{ \Carbon\Carbon::parse($lote->promesa_at)->translatedFormat('D d M · g:i a') }}</b>
      </p>
    @endif
    @if($lote->estado === 'listo')
      <p style="text-align:center; font-size:14px; font-weight:700; color:#15803d; margin:14px 0 0;">¡Tu ropa te espera! 🎉</p>
    @endif
  </div>

  <div class="card" style="animation-delay:.12s">
    <b style="font-size:13px;">Tus prendas ({{ count($prendas) }})</b>
    @foreach($prendas as $p)
      @php [$bg, $fg] = $tintes[$p->estado] ?? $tintes['recibido']; @endphp
      <div class="fila">
        <b style="color:#94a3b8; font-size:11px;">#{{ str_pad($p->num, 2, '0', STR_PAD_LEFT) }}</b>
        <span>{{ $p->prenda }}@if($p->servicio) · <span style="color:#64748b">{{ $p->servicio }}</span>@endif</span>
        <span class="est" style="background: {{ $bg }}; color: {{ $fg }};">{{ ucfirst($p->estado) }}</span>
      </div>
    @endforeach
    <div class="fila" style="font-weight:800;">Total <span style="margin-left:auto;">S/ {{ number_format($lote->total, 2) }}</span></div>
  </div>
</main>
<footer>Esta página se actualiza sola · {{ $marca }}</footer>
<script>
  // Refresco suave: si el estado cambió en el servidor, recarga la página.
  const estadoActual = @json($lote->estado);
  setInterval(async () => {
    try {
      const r = await fetch(location.pathname.replace(/\/$/, '') + '/datos');
      const j = await r.json();
      if (j.estado && j.estado !== estadoActual) location.reload();
    } catch {}
  }, 25000);
</script>
</body>
</html>
