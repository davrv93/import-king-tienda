<?php

namespace App\Http\Controllers;

use App\Services\SunatGreenletService;
use Illuminate\Http\Request;

class SunatPublicDocumentController extends Controller
{
    private SunatGreenletService $sunat;

    public function __construct(SunatGreenletService $sunat)
    {
        $this->sunat = $sunat;
    }

    /** GET /consultar — página pública para consultar comprobantes y guías por número. */
    public function consultar(Request $request)
    {
        $q = trim((string) $request->query('q', ''));
        $html = '<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Consulta pública de comprobantes electrónicos</title>'
            . $this->style()
            . '</head><body><main class="wrap">'
            . '<section class="hero"><div><h1>Consulta pública</h1><p>Verifica el estado ante SUNAT de comprobantes y guías de remisión electrónicas.</p></div></section>'
            . '<section class="card"><form id="f" onsubmit="return false"><label class="muted" style="font-size:13px;font-weight:800">Número del documento (serie-correlativo)</label>'
            . '<div class="buttons" style="margin-top:8px"><input id="q" placeholder="Ej. T001-000001, F001-000123, B001-000045" value="' . $this->e($q) . '" style="flex:1;min-width:200px;padding:11px 12px;border:1px solid #cbd5e1;border-radius:12px;font-size:15px"><button class="btn primary" id="b" type="submit">Consultar</button></div>'
            . '<p class="muted" id="msg" style="margin-top:10px"></p></form></section>'
            . '<div id="res"></div></main><script>' . $this->consultarJs() . '</script></body></html>';

        return response($html, 200)->header('Content-Type', 'text/html; charset=UTF-8');
    }

    private function consultarJs(): string
    {
        return <<<'JS'
(function(){
  var qi=document.getElementById('q'),b=document.getElementById('b'),msg=document.getElementById('msg'),res=document.getElementById('res'),f=document.getElementById('f');
  function esc(s){return String(s==null?'':s).replace(/[&<>"]/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c];});}
  function go(){
    var q=qi.value.trim(); if(!q){msg.textContent='Escribe un número de documento.';return;}
    msg.textContent='Buscando…'; res.innerHTML=''; b.classList.add('disabled');
    fetch('search.json?q='+encodeURIComponent(q),{headers:{'Accept':'application/json'}})
      .then(function(r){return r.json();})
      .then(function(d){
        b.classList.remove('disabled');
        if(!d||!d.ok||!d.count){msg.textContent=(d&&d.message)||'No se encontró un documento con ese número.';return;}
        msg.textContent=d.count+' documento(s) encontrado(s).';
        res.innerHTML=d.documents.map(function(doc){
          var ok=(doc.sunat_status==='aceptado'||doc.accepted);
          var badge='<span class="badge '+(ok?'ok':'warn')+'">'+esc(ok?'Aceptado por SUNAT':(doc.sunat_status||'Pendiente'))+'</span>';
          var files=(doc.files||[]).filter(function(x){return x.url;}).map(function(x){return '<a class="btn" href="'+esc(x.url)+'">'+esc(String(x.label||x.type||'archivo').toUpperCase())+'</a>';}).join('');
          return '<section class="card"><div class="hero" style="box-shadow:none;border:0;padding:0;margin:0"><div><h1 style="font-size:20px">'+esc(doc.document_number)+'</h1><p>'+esc(doc.sunat_label||doc.document_type||'')+(doc.customer_name?' · '+esc(doc.customer_name):'')+(doc.created_at?' · '+esc(String(doc.created_at).slice(0,10)):'')+'</p></div>'+badge+'</div>'
            +'<div class="buttons" style="margin-top:12px"><a class="btn primary" href="'+esc(doc.public_url)+'">Ver documento</a>'+files+'</div></section>';
        }).join('');
      })
      .catch(function(){b.classList.remove('disabled');msg.textContent='No se pudo consultar. Intenta de nuevo.';});
  }
  f.addEventListener('submit',go);
  if(qi.value.trim())go();
})();
JS;
    }

    public function search(Request $request)
    {
        $identifier = (string)($request->query('q', $request->query('document', $request->query('identifier', ''))));
        $payload = $this->sunat->publicSearchByIdentifier($identifier);
        return response()->json($payload, empty($payload['ok']) ? 422 : 200)
            ->header('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
    }

    public function show(string $source, $id, string $token)
    {
        $payload = $this->sunat->publicDocument($source, $id, $token);
        if (empty($payload['ok'])) {
            return response($this->errorHtml($payload['message'] ?? 'Documento no disponible.'), $payload['status'] ?? 404)
                ->header('Content-Type', 'text/html; charset=utf-8');
        }
        return response($this->documentHtml($payload, $source, $id, $token), 200)
            ->header('Content-Type', 'text/html; charset=utf-8')
            ->header('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
    }

    public function status(string $source, $id, string $token)
    {
        $payload = $this->sunat->publicDocument($source, $id, $token);
        return response()->json($payload, empty($payload['ok']) ? ($payload['status'] ?? 404) : 200);
    }

    public function download(Request $request, string $source, $id, string $token)
    {
        $payload = $this->sunat->publicDocument($source, $id, $token);
        if (empty($payload['ok'])) {
            return response($this->errorHtml($payload['message'] ?? 'Documento no disponible.'), $payload['status'] ?? 404)
                ->header('Content-Type', 'text/html; charset=utf-8');
        }
        $type = strtolower((string)$request->query('type', 'zip'));
        $file = $this->sunat->downloadDocumentFile($source, $id, $type);
        if (empty($file['ok'])) {
            return response($this->errorHtml($file['message'] ?? 'Archivo no disponible.'), $file['status'] ?? 400)
                ->header('Content-Type', 'text/html; charset=utf-8');
        }
        $filename = preg_replace('/[^A-Za-z0-9_\.\-]/', '_', (string)$file['filename']);
        return response($file['content'], 200, [
            'Content-Type' => $file['mime'] ?? 'application/octet-stream',
            'Content-Disposition' => 'attachment; filename="'.$filename.'"',
            'Cache-Control' => 'no-store, no-cache, must-revalidate, max-age=0',
        ]);
    }

    private function documentHtml(array $payload, string $source, $id, string $token): string
    {
        $doc = $payload['document'];
        $cfg = $payload['config'];
        $latest = $payload['latest_response'] ?: [];
        $files = $payload['files'] ?: [];
        // Relativo al propio documento (…/{source}/{id}/{token}) para respetar el
        // subpath de la instancia (/frio, /frigorifico, …). Un '/cpe/...' absoluto
        // caía al dominio raíz y perdía el tenant.
        $downloadBase = rawurlencode((string)$token).'/download?type=';
        $status = $doc['sunat_status'] ?? 'pendiente_envio';
        $isAccepted = $status === 'aceptado' || (($latest['sunat_response']['code'] ?? null) === 0) || !empty($doc['cdr']);
        $rows = '';
        foreach (($doc['items'] ?? []) as $it) {
            $it = (array)$it;
            $qty = $this->e($it['qty'] ?? $it['quantity'] ?? '1');
            $desc = $this->e($it['product_name'] ?? $it['name'] ?? $it['description'] ?? 'Item');
            $lot = $this->e($it['lot'] ?? $it['lote'] ?? '-');
            $rs = $this->e($it['sanitary_registry'] ?? $it['registro_sanitario'] ?? $it['rs'] ?? '-');
            $lab = $this->e($it['manufacturer'] ?? '');
            $unit = number_format((float)($it['unit_price'] ?? $it['price'] ?? 0), 2);
            $total = number_format((float)($it['total'] ?? (($it['unit_price'] ?? 0) * ($it['qty'] ?? 1))), 2);
            $rows .= "<tr><td><b>{$desc}</b><small>Lote: {$lot} · RS: {$rs}" . ($lab !== '' ? " · Lab: {$lab}" : '') . "</small></td><td>{$qty}</td><td>S/ {$unit}</td><td>S/ {$total}</td></tr>";
        }
        if ($rows === '') $rows = '<tr><td colspan="4" class="muted">Sin detalle de ítems.</td></tr>';
        $buttons = '';
        foreach ($files as $file) {
            $disabled = empty($file['available']);
            $type = $this->e($file['type']);
            $label = $this->e($file['label']);
            $buttons .= $disabled ? "<span class=\"btn disabled\">{$label}</span>" : "<a class=\"btn\" href=\"{$downloadBase}{$type}\">{$label}</a>";
        }
        $cdrMessage = $this->e($latest['message'] ?? $latest['sunat_response']['description'] ?? $latest['sunat_response']['message'] ?? '');
        $brandLogo = !empty($cfg['logo_data'])
            ? '<img src="'.$this->e($cfg['logo_data']).'" alt="Logo" style="width:76px;height:76px;object-fit:contain;border-radius:18px;border:1px solid #dbe3ef;background:#fff;padding:8px">'
            : '<div style="width:76px;height:76px;border-radius:18px;display:grid;place-items:center;background:linear-gradient(135deg,#0f766e,#1e5fbf);color:#fff;font-size:26px;font-weight:900;letter-spacing:.08em">'.strtoupper($this->e(substr((string)($cfg['nombre_comercial'] ?? 'BL'), 0, 2))).'</div>';
        $brandHtml = '<div style="display:flex;align-items:center;gap:14px;min-width:0">'
            . $brandLogo
            . '<div style="min-width:0">'
            . '<h1 style="margin:0;font-size:24px;line-height:1.05">'.$this->e($doc['sunat_label']).' '.$this->e($doc['document_number']).'</h1>'
            . '<p style="margin:6px 0 0;color:#64748b">'.$this->e($cfg['razon_social']).' · RUC '.$this->e($cfg['ruc']).'</p>'
            . '</div></div>';
        $html = '<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>'.$this->e($doc['document_number']).'</title>'.$this->style().'</head><body>';
        $html .= '<main class="wrap"><section class="hero">'.$brandHtml.'<span class="badge '.($isAccepted ? 'ok' : 'warn').'">'.($isAccepted ? 'ACEPTADO SUNAT' : strtoupper($this->e($status))).'</span></section>';
        $html .= '<section class="card"><h2>Representación impresa</h2><div class="grid"><div><b>Emisor</b><p>'.$this->e($cfg['nombre_comercial']).'<br>'.$this->e($cfg['direccion']).'<br>'.$this->e($cfg['distrito']).' / '.$this->e($cfg['provincia']).' / '.$this->e($cfg['departamento']).'</p></div><div><b>Cliente</b><p>'.$this->e($doc['customer_name'] ?: 'Cliente varios').'<br>Doc: '.$this->e($doc['customer_document'] ?: '-').'</p></div><div><b>Fecha emisión</b><p>'.$this->e(substr((string)($doc['created_at'] ?? date('Y-m-d')),0,19)).'</p></div><div><b>Estado</b><p>'.$this->e($status).($cdrMessage ? '<br><small>'.$cdrMessage.'</small>' : '').'</p></div></div>';
        $html .= '<table><thead><tr><th>Descripción</th><th>Cant.</th><th>Unit.</th><th>Total</th></tr></thead><tbody>'.$rows.'</tbody></table>';
        $html .= '<div class="totals"><p>Op. gravada <b>S/ '.number_format((float)($doc['base'] ?? 0),2).'</b></p><p>IGV <b>S/ '.number_format((float)($doc['igv'] ?? 0),2).'</b></p><p class="grand">TOTAL <b>S/ '.number_format((float)($doc['total'] ?? 0),2).'</b></p></div>';
        $html .= '<div class="qr"><b>URL pública de validación</b><p>'.$this->e($payload['public_url']).'</p></div></section>';
        $html .= '<section class="card"><h2>Archivos disponibles</h2><p class="muted">Acceso público protegido por token para cliente, contabilidad o verificación documental.</p><div class="buttons"><button class="btn primary" onclick="window.print()">Imprimir / guardar PDF</button>'.$buttons.'<a class="btn" href="'.rawurlencode((string)$token).'/status.json">JSON</a><a class="btn" href="../../consultar?q='.rawurlencode((string)$doc['document_number']).'">Buscar otro</a></div></section>';
        $html .= '</main></body></html>';
        return $html;
    }

    private function errorHtml(string $message): string
    {
        return '<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Documento no disponible</title>'.$this->style().'</head><body><main class="wrap"><section class="card"><h1>Documento no disponible</h1><p>'.$this->e($message).'</p></section></main></body></html>';
    }

    private function style(): string
    {
        return '<style>body{margin:0;background:#f3f6fb;color:#0f172a;font-family:Inter,system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}.wrap{max-width:920px;margin:24px auto;padding:0 14px}.hero,.card{background:#fff;border:1px solid #dbe3ef;border-radius:18px;box-shadow:0 14px 30px rgba(15,23,42,.08);padding:18px;margin-bottom:14px}.hero{display:flex;align-items:center;justify-content:space-between;gap:12px}.hero h1{margin:0;font-size:24px}.hero p,.card p{margin:6px 0;color:#64748b}.badge{display:inline-flex;border-radius:999px;border:1px solid #dbe3ef;padding:7px 12px;font-size:12px;font-weight:900}.badge.ok{background:#ecfdf5;color:#047857;border-color:#86efac}.badge.warn{background:#fffbeb;color:#b45309;border-color:#fde68a}.grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px}.grid>div{border:1px solid #e5edf6;border-radius:14px;padding:10px}table{width:100%;border-collapse:collapse;margin-top:12px}th,td{padding:9px;border-bottom:1px solid #e5edf6;text-align:left;vertical-align:top}th{font-size:12px;text-transform:uppercase;color:#64748b}td small{display:block;color:#64748b;margin-top:2px}.totals{margin-left:auto;max-width:300px;margin-top:12px}.totals p{display:flex;justify-content:space-between}.grand{font-size:20px;color:#0f172a!important}.qr{border:1px dashed #94a3b8;border-radius:14px;padding:10px;margin-top:12px}.qr p{word-break:break-all}.buttons{display:flex;gap:8px;flex-wrap:wrap}.btn{display:inline-flex;align-items:center;justify-content:center;border:1px solid #cbd5e1;border-radius:12px;background:#fff;color:#0f172a;text-decoration:none;font-weight:800;padding:10px 12px;cursor:pointer}.btn.primary{background:#0f172a;color:#fff}.btn.disabled{opacity:.45;pointer-events:none}.muted{color:#64748b}@media(max-width:640px){.hero,.grid{display:block}.hero .badge{margin-top:10px}.grid>div{margin-top:8px}}@media print{body{background:#fff}.wrap{margin:0;max-width:none}.buttons,.btn{display:none!important}.hero,.card{box-shadow:none;border-radius:0;border-color:#111}}</style>';
    }

    private function e($value): string
    {
        return htmlspecialchars((string)$value, ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8');
    }
}
