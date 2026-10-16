<?php
// Datos públicos de Import King tomados de su tienda en Tumisoft (16-10-2026): dirección, teléfono,
// correo, horario y la cuenta para transferencias. El número de Yape NO está publicado allí: queda
// vacío hasta que el dueño lo dé (el checkout muestra entonces el WhatsApp para pedirlo).
use App\Support\GlobalSetting;
use Illuminate\Support\Facades\DB;

$cid = (int) DB::table('companies')->where('slug', 'import-king')->value('id');
DB::table('companies')->where('id', $cid)->update([
    'direccion' => 'ASOC. Villa los Sauces Mz D Lt 2A', 'telefono' => '925064242',
    'email' => 'importacionesking9@gmail.com', 'updated_at' => now(),
]);
$k = "vitrina.c{$cid}.json";
$c = json_decode((string) GlobalSetting::get($k), true) ?: [];
$c['whatsapp'] = '925064242';
$c['horario'] = $c['horario'] ?? 'Todos los días';
$c['pagos'] = [
    'transferencia' => ['banco' => 'BCP', 'cuenta' => '54097068547060', 'cci' => '00254019706854706034', 'titular' => 'Lavinna Isabel Zúñiga Flores'],
    'yape' => $c['pagos']['yape'] ?? ['numero' => '', 'titular' => ''],
];
GlobalSetting::set($k, json_encode($c, JSON_UNESCAPED_UNICODE));
echo "datos de la tienda listos para empresa {$cid}\n";
