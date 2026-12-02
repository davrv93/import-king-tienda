<?php
require __DIR__.'/../../vendor/autoload.php';
$app=require __DIR__.'/../../bootstrap/app.php';$app->make(Illuminate\Contracts\Console\Kernel::class)->bootstrap();
echo json_encode(['gemini'=>App\Support\Botica\Bot\ConocimientoGemini::disponible(), 'modelos'=>App\Support\Botica\Bot\ConocimientoGemini::modelos(), 'empresa'=>Illuminate\Support\Facades\DB::table('companies')->where('slug','import-king')->value('id'), 'rutas'=>app('router')->getRoutes()->match(Illuminate\Http\Request::create('/api/botica/whatsapp/bot/conocimiento','GET'))->getActionName()], JSON_UNESCAPED_UNICODE),"\n";
