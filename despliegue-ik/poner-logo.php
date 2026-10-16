<?php
// Logo de Import King (el de su tienda en Tumisoft, con contraste subido para la ticketera)
// como logo de la empresa: lo usan el ticket, el login y /public/company/logo.
use Illuminate\Support\Facades\DB;
$f = getenv('IK_LOGO') ?: '/tmp/logo-import-king.png';
$b64 = base64_encode(file_get_contents($f));
DB::table('companies')->where('slug', 'import-king')->update(['logo_data' => 'data:image/png;base64,' . $b64, 'updated_at' => now()]);
echo 'logo guardado (' . strlen($b64) . " b64)\n";
