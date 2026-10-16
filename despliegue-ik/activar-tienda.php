<?php
// Registra la app vitrina-web (ningún seeder de pjgfarma la crea) y la deja ACTIVA para Import King:
// es la llave que enciende la tienda pública (TiendaController::abierta). Idempotente.
use Illuminate\Support\Facades\DB;

$cid = (int) DB::table('companies')->where('slug', 'import-king')->value('id');
if (! $cid) { echo "sin empresa import-king\n"; return; }
DB::table('core_apps')->insertOrIgnore([
    'slug' => 'vitrina-web', 'name' => 'Tienda web', 'version' => '1.0.0', 'category' => 'ventas', 'icon' => '🪞',
    'short_description' => 'Tienda pública con pedidos y número de orden.', 'publisher' => 'PjgFact',
    'is_implemented' => true, 'status' => 'available', 'sort_order' => 50, 'created_at' => now(), 'updated_at' => now(),
]);
$app = DB::table('core_apps')->where('slug', 'vitrina-web')->first();
DB::table('core_app_installations')->updateOrInsert(
    ['company_id' => $cid, 'app_id' => $app->id],
    ['app_slug' => 'vitrina-web', 'version' => '1.0.0', 'status' => 'active', 'installed_at' => now(),
     'activated_at' => now(), 'created_at' => now(), 'updated_at' => now()]
);
echo "tienda activa para empresa {$cid}\n";
