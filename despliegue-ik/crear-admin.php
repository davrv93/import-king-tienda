<?php
// Usuario «admin» de Import King: entra con «admin» o con «admin@import-king.pe».
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Hash;
$cid = (int) DB::table('companies')->where('slug', 'import-king')->value('id');
$pw = (string) getenv('IK_PASS_ADMIN');
if ($pw === '') { echo "falta IK_PASS_ADMIN\n"; return; }
$max = DB::table('users')->max('id'); if ($max) DB::statement("SELECT setval(pg_get_serial_sequence('users','id'), " . ((int) $max) . ")");
DB::table('users')->updateOrInsert(['email' => 'admin@import-king.pe'], [
    'name' => 'Administrador', 'email' => 'admin@import-king.pe', 'role' => 'admin',
    'password' => Hash::make($pw), 'is_active' => true, 'company_id' => $cid,
    'created_at' => now(), 'updated_at' => now(),
]);
echo "admin listo (company {$cid})\n";
