<?php
/** Comprobación después del despliegue: lecturas y simulación. No envía WhatsApp. */
require '/var/www/html/vendor/autoload.php';
$app = require '/var/www/html/bootstrap/app.php';
$app->make(Illuminate\Contracts\Console\Kernel::class)->bootstrap();
use Illuminate\Support\Facades\{DB, Http};
use App\Support\Botica\Bot\{Config, Motor, Conocimiento};
$c = DB::table('companies')->where('slug', 'import-king')->first();
$u = App\User::where('company_id', $c->id)->where('role', 'admin')->where('is_active', true)->firstOrFail();
$plain = Illuminate\Support\Str::random(80); $id = hash('sha256', $plain);
App\Models\OAuthAccessToken::create(['id' => $id, 'user_id' => $u->id, 'client_id' => config('oauth.client_id'), 'company_id' => $c->id,
    'name' => 'Verificación conocimiento temporal', 'scopes' => '["*"]', 'revoked' => false, 'expires_at' => now()->addMinutes(2)]);
try {
    $ruta = 'https://import-king.org/api/botica/whatsapp/bot/conocimiento';
    $sin = Http::timeout(20)->get($ruta);
    $con = Http::withToken($plain)->withHeaders(['X-Tenant-Slug' => 'import-king'])->timeout(20)->get($ruta);
    $sim = Http::withToken($plain)->withHeaders(['X-Tenant-Slug' => 'import-king'])->timeout(20)
        ->post('https://import-king.org/api/botica/whatsapp/bot/simular', ['texto' => 'menu']);
    echo json_encode(['sin_sesion' => $sin->status(), 'autenticado' => $con->status(), 'simulador' => $sim->status(),
        'conocimiento_activo' => Config::de($c->id)['ia']['conocimiento'], 'tablas' => Conocimiento::disponible(),
        'colecciones' => array_keys($con->json() ?? []), 'menu_responde' => count($sim->json('respuestas') ?? []) > 0], JSON_UNESCAPED_UNICODE), "\n";
    if ($sin->status() !== 401 || $con->status() !== 200 || $sim->status() !== 200) throw new RuntimeException('Falló la verificación HTTP.');
} finally { DB::table('oauth_access_tokens')->where('id', $id)->delete(); }
