{{-- Verificación PÚBLICA de una receta (QR impreso): confirma que la receta
     existe, quién la firmó (CMP) y su estado. SIN nota clínica ni datos
     sensibles del paciente más allá del nombre. --}}
<!doctype html>
<html lang="es">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{{ $receta->codigo }} · {{ $marca }}</title>
<style>
  body { margin: 0; background: #f2f6f9; color: #0f172a; font-family: system-ui, -apple-system, "Segoe UI", sans-serif; }
  .wrap { max-width: 460px; margin: 0 auto; padding: 26px 16px; }
  .card { background: #fff; border: 1px solid #dde4ec; border-radius: 14px; padding: 20px; margin-top: 14px; }
  .ok { display: inline-block; background: rgba(4,120,87,.09); color: #047857; border: 1px solid rgba(4,120,87,.22);
        border-radius: 999px; font-size: 12px; font-weight: 800; padding: 4px 12px; }
  .anulada { background: rgba(220,38,38,.09); color: #dc2626; border-color: rgba(220,38,38,.22); }
  h1 { font-size: 18px; margin: 0 0 2px; }
  .fila { display: flex; justify-content: space-between; padding: 7px 0; border-bottom: 1px solid #f4f7fa; font-size: 13.5px; }
  .fila:last-child { border-bottom: 0; }
  .muted { color: #64748b; font-size: 12px; }
</style>
</head>
<body>
<div class="wrap">
  <div class="card" style="text-align:center;">
    <div class="muted">{{ $marca }} · Verificación de receta</div>
    <h1>{{ $receta->codigo }}</h1>
    <span class="ok {{ $receta->estado === 'anulada' ? 'anulada' : '' }}">
      {{ strtoupper($receta->estado) }}
    </span>
    <div class="muted" style="margin-top:8px;">
      Emitida el {{ \Carbon\Carbon::parse($receta->created_at)->format('d/m/Y g:i a') }}
      @if($receta->valida_hasta) · válida hasta {{ \Carbon\Carbon::parse($receta->valida_hasta)->format('d/m/Y') }} @endif
    </div>
  </div>
  <div class="card">
    <div class="fila"><span class="muted">Médico</span><b>{{ $receta->doctor_nombre }}</b></div>
    <div class="fila"><span class="muted">Colegiatura</span><b>CMP {{ $receta->cmp }}</b></div>
    @if($receta->especialidad)<div class="fila"><span class="muted">Especialidad</span><b>{{ $receta->especialidad }}</b></div>@endif
    <div class="fila"><span class="muted">Medicamentos</span><b>{{ count($items) }}</b></div>
  </div>
  <div class="card">
    @foreach($items as $i)
      <div class="fila">
        <span>{{ $i->nombre }}@if($i->dosis) <span class="muted">· {{ $i->dosis }}</span>@endif</span>
        <b>× {{ rtrim(rtrim(number_format($i->cantidad, 2), '0'), '.') }}</b>
      </div>
    @endforeach
  </div>
  <p class="muted" style="text-align:center;">Esta página confirma la autenticidad de la receta emitida en {{ $marca }}.</p>
</div>
</body>
</html>
