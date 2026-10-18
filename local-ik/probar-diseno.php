<?php

// Ejecutar únicamente en el backend LOCAL, con artisan tinker --execute:
// require '/var/www/html/../local-ik/probar-diseno.php' (o copiar a /tmp).
// Toda escritura queda en una transacción que SIEMPRE se revierte.
use App\Http\Controllers\Api\TiendaController;
use App\Http\Controllers\Api\VitrinaController;
use App\Support\GlobalSetting;
use App\Support\TiendaDiseno;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Validation\ValidationException;

if (!app()->environment('local')) throw new RuntimeException('Esta prueba es solo para el entorno local.');
$comprobar = static function ($condicion, $mensaje) {
    if (!$condicion) throw new RuntimeException($mensaje);
};
$tenant = DB::table('companies')->where('slug', 'import-king')->first();
$comprobar($tenant !== null, 'Falta la empresa local Import King.');
$otro = DB::table('companies')->where('id', '!=', $tenant->id)->first();
$otraClave = $otro ? "vitrina.c{$otro->id}.json" : null;
$antesOtro = $otraClave ? GlobalSetting::get($otraClave) : null;
$clave = "vitrina.c{$tenant->id}.json";
$antes = GlobalSetting::get($clave);
$anteriorTenant = app()->bound('tenant') ? app('tenant') : null;

DB::beginTransaction();
try {
    app()->instance('tenant', $tenant);
    $controller = new class extends VitrinaController {
        public function qrB64(string $url): ?string { return null; }
    };
    $peticion = Request::create('/', 'POST', ['diseno' => [
        'catalogo_por_pagina' => 8, 'catalogo_columnas' => 3,
        'ciudad_activa' => false, 'ciudad_resena' => 'Reseña de prueba local',
        'desconocido' => 'no debe publicarse',
    ]]);
    $r = $controller->config($peticion)->getData(true);
    $comprobar($r['config']['diseno']['catalogo_por_pagina'] === 8, 'No se guardó la paginación.');
    $comprobar(!array_key_exists('desconocido', $r['config']['diseno']), 'Se aceptó una clave ajena al contrato.');
    $publico = (new TiendaController)->inicio()->getData(true);
    $comprobar($publico['diseno'] === $r['config']['diseno'], 'La tienda no recibe el mismo diseño que el Sistema.');
    $comprobar($publico['diseno']['ciudad_activa'] === false, 'Se perdió el valor falso.');
    $previo = json_decode($antes ?: '{}', true);
    $guardado = json_decode(GlobalSetting::get($clave), true);
    unset($previo['diseno'], $guardado['diseno']);
    $comprobar($previo === $guardado, 'Se alteró configuración ajena al diseño.');
    $comprobar(!$otraClave || GlobalSetting::get($otraClave) === $antesOtro, 'Se modificó otro tenant.');
    $parcial = TiendaDiseno::guardar(Request::create('/', 'POST', ['diseno' => ['animaciones' => false]]), $publico['diseno']);
    $comprobar($parcial['catalogo_por_pagina'] === 8 && $parcial['animaciones'] === false, 'La actualización parcial perdió valores.');
    foreach ([['catalogo_columnas' => 90], ['catalogo_por_pagina' => 0], ['ciudad_resena' => str_repeat('x', 601)], ['ciudad_activa' => 'incorrecto']] as $invalido) {
        $rechazado = false;
        try { TiendaDiseno::guardar(Request::create('/', 'POST', ['diseno' => $invalido]), []); }
        catch (ValidationException $e) { $rechazado = true; }
        $comprobar($rechazado, 'Se aceptó una opción inválida.');
    }
    echo "OK: configuración guardada, contrato público, actualización parcial, validación y aislamiento de empresa.\n";
} finally {
    DB::rollBack();
    if ($anteriorTenant !== null) app()->instance('tenant', $anteriorTenant);
    else app()->forgetInstance('tenant');
}
$comprobar(GlobalSetting::get($clave) === $antes, 'La prueba no revirtió la configuración local.');
echo "OK: transacción revertida; configuración local intacta.\n";
