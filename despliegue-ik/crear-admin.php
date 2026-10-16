<?php
// Administrador de Import King. Por defecto «admin»; con IK_ADMIN_USUARIO / IK_ADMIN_NOMBRE crea otro
// (p. ej. «alvaro»). Entra con el usuario a secas o con usuario@import-king.pe. Clave en IK_PASS_ADMIN.
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Hash;
$cid = (int) DB::table('companies')->where('slug', 'import-king')->value('id');
$pw = (string) getenv('IK_PASS_ADMIN');
if ($pw === '') { echo "falta IK_PASS_ADMIN\n"; return; }
$max = DB::table('users')->max('id'); if ($max) DB::statement("SELECT setval(pg_get_serial_sequence('users','id'), " . ((int) $max) . ")");
$usuario = strtolower(trim((string) (getenv('IK_ADMIN_USUARIO') ?: 'admin')));
$email = str_contains($usuario, '@') ? $usuario : $usuario . '@import-king.pe';
$nombre = (string) (getenv('IK_ADMIN_NOMBRE') ?: 'Administrador');
DB::table('users')->updateOrInsert(['email' => $email], [
    'name' => $nombre, 'email' => $email, 'role' => 'admin',
    'password' => Hash::make($pw), 'is_active' => true, 'company_id' => $cid,
    'created_at' => now(), 'updated_at' => now(),
]);
echo "{$email} listo (company {$cid})\n";
