<?php
// Siembra (idempotente) de los administradores de Import King.
// Las claves NO viven aquí: llegan por entorno (IK_PASS_HENRRY, IK_PASS_DAVRV93).
// Uso, dentro del contenedor backend:
//   docker cp despliegue-ik/crear-admins.php ik_tienda_backend:/tmp/ik-users.php
//   docker exec -e IK_PASS_HENRRY=... -e IK_PASS_DAVRV93=... ik_tienda_backend \
//     php /var/www/html/artisan tinker --execute='require "/tmp/ik-users.php";'
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Hash;

$admins = [
    ['email' => 'henrry@import-king.pe',   'name' => 'Henrry Perez Alarcon', 'env' => 'IK_PASS_HENRRY'],
    ['email' => 'davrv93@import-king.pe',  'name' => 'David Roncal',         'env' => 'IK_PASS_DAVRV93'],
];

try {
    $cid = DB::table('companies')->where('slug', 'import-king')->value('id');
    if (!$cid) {
        throw new \RuntimeException("No existe la empresa con slug 'import-king'");
    }

    // Las migraciones siembran filas con id explícito sin avanzar la secuencia
    // (mismo cuidado que seed-empresa.php): alinearla antes de insertar.
    $max = DB::table('users')->max('id');
    if ($max) {
        DB::statement("SELECT setval(pg_get_serial_sequence('users','id'), " . ((int) $max) . ")");
    }

    $now = now();
    $creados = [];
    foreach ($admins as $a) {
        $pass = getenv($a['env']);
        if ($pass === false || $pass === '') {
            throw new \RuntimeException("Falta la variable de entorno {$a['env']} para {$a['email']}");
        }
        DB::table('users')->updateOrInsert(['email' => $a['email']], [
            'name'       => $a['name'],
            'email'      => $a['email'],
            'role'       => 'admin',
            'password'   => Hash::make($pass),
            'is_active'  => true,
            'company_id' => $cid,
            'created_at' => $now,
            'updated_at' => $now,
        ]);
        $creados[] = $a['email'];
    }

    echo "company_id=" . (int) $cid . "\n";
    echo "usuarios: " . implode(', ', $creados) . "\n";
} catch (\Throwable $t) {
    echo "ERROR: " . $t->getMessage() . "\n";
}
