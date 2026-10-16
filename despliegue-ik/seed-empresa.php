<?php
// Copia de pjgfarma/provisioner/templates/seed.php: crea o reutiliza la empresa, sus series y el admin.
// Los datos llegan en base64 en lugar de @@B64@@ (lo reemplaza primera-vez.sh).
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Facades\Schema;

$d = json_decode(base64_decode('@@B64@@'), true);
$e = $d['empresa']; $a = $d['admin']; $now = now();
try {
    // Las migraciones siembran filas con id EXPLÍCITO (empresa 'pjg' id=1) sin
    // avanzar la secuencia → insertGetId chocaría con companies_pkey. Alinear.
    foreach (['companies', 'users', 'providers', 'categories'] as $t) {
        $max = DB::table($t)->max('id');
        if ($max) {
            DB::statement("SELECT setval(pg_get_serial_sequence('$t','id'), " . ((int) $max) . ")");
        }
    }

    // La empresa semilla 'pjg' retiene el domain_alias del apex (UNIQUE):
    // liberarlo antes de asignárselo a la empresa nueva (gotcha DEPLOY.md §0.bis).
    $freed = DB::table('companies')
        ->where('domain_alias', $d['domain_alias'])
        ->where('slug', '!=', $d['slug'])
        ->update(['domain_alias' => null]);

    // Buscar por slug O por RUC: si el RUC del cliente coincide con el de la
    // empresa semilla del template (caso Botica Lima: la migración base siembra
    // 'pjg' con el MISMO ruc 20612655392), se REUTILIZA esa empresa en vez de
    // insertar y chocar con companies_ruc_unique.
    $existing = DB::table('companies')
        ->where('slug', $d['slug'])
        ->orWhere('ruc', $e['ruc'])
        ->first();
    if ($existing) {
        $cid = $existing->id;
        // Repurposar: imprimir NUESTRA identidad sobre la empresa hallada.
        $repurpose = [
            'slug'             => $d['slug'],
            'nombre_comercial' => $e['nombre_comercial'],
            'razon_social'     => $e['razon_social'],
            'ruc'              => $e['ruc'],
            'sunat_mode'       => $e['sunat_mode'] ?? 'beta',
            'is_active'        => true,
            'updated_at'       => $now,
        ];
        foreach (['telefono','email','direccion','ubigeo','distrito','provincia','departamento','accent_color'] as $c) {
            if (array_key_exists($c, $e) && $e[$c] !== null && $e[$c] !== '') $repurpose[$c] = $e[$c];
        }
        if (Schema::hasColumn('companies', 'business_type')) $repurpose['business_type'] = $e['business_type'] ?? 'farmacia';
        if (!empty($e['login_giro']) && Schema::hasColumn('companies', 'config_json')) {
            $cj = json_decode((string) (DB::table('companies')->where('id', $cid)->value('config_json') ?? ''), true) ?: [];
            $cj['loginGiro'] = $e['login_giro'];
            $repurpose['config_json'] = json_encode($cj, JSON_UNESCAPED_UNICODE);
        }
        if (Schema::hasColumn('companies', 'plan_id')) { $repurpose['plan_id'] = $e['plan_id'] ?? 'emprendedor'; $repurpose['plan_starts_at'] = $now->toDateString(); }
        DB::table('companies')->where('id', $cid)->update($repurpose);
    } else {
        $row = [
            'slug'             => $d['slug'],
            'nombre_comercial' => $e['nombre_comercial'],
            'razon_social'     => $e['razon_social'],
            'ruc'              => $e['ruc'],
            'domain_alias'     => $d['domain_alias'],
            'telefono'         => $e['telefono'] ?? null,
            'email'            => $e['email'] ?? null,
            'direccion'        => $e['direccion'] ?? null,
            'ubigeo'           => $e['ubigeo'] ?? null,
            'distrito'         => $e['distrito'] ?? null,
            'provincia'        => $e['provincia'] ?? 'Lima',
            'departamento'     => $e['departamento'] ?? 'Lima',
            'sunat_mode'       => $e['sunat_mode'] ?? 'beta',
            'accent_color'     => $e['accent_color'] ?? '#1e3a5f',
            'is_active'        => true,
            'created_at'       => $now,
            'updated_at'       => $now,
        ];
        if (Schema::hasColumn('companies', 'business_type')) {
            $row['business_type'] = $e['business_type'] ?? 'farmacia';
        }
        if (!empty($e['login_giro']) && Schema::hasColumn('companies', 'config_json')) {
            $row['config_json'] = json_encode(['loginGiro' => $e['login_giro']], JSON_UNESCAPED_UNICODE);
        }
        if (Schema::hasColumn('companies', 'plan_id')) {
            $row['plan_id'] = $e['plan_id'] ?? 'emprendedor';
            $row['plan_starts_at'] = $now->toDateString();
        }
        $cid = DB::table('companies')->insertGetId($row);
    }
    if ($existing) {
        // Reanudación: asegurar que el alias apunte a NUESTRA empresa
        DB::table('companies')->where('id', $cid)
            ->update(['domain_alias' => $d['domain_alias'], 'is_active' => true]);
    }

    // Personalización del login (logo/fondo como data URI, igual que la app;
    // guardas hasColumn por si la plantilla es anterior a esas migraciones).
    // Se aplica también en reanudación (update idempotente).
    $brandUpd = [];
    foreach (['logo_data', 'login_bg_image', 'login_style', 'login_animation',
              'login_bg_overlay'] as $c) {
        if (array_key_exists($c, $e) && $e[$c] !== null && $e[$c] !== ''
            && Schema::hasColumn('companies', $c)) {
            $brandUpd[$c] = $e[$c];
        }
    }
    if ($brandUpd) {
        $brandUpd['updated_at'] = $now;
        DB::table('companies')->where('id', $cid)->update($brandUpd);
    }

    // Series de documentos por empresa — sin esto el POS rechaza la venta con
    // "No existe una serie válida…". Mismos defaults que createDefaultSeries.
    $seriesCreadas = 0;
    if (Schema::hasTable('document_series')) {
        $defs = [
            ['factura', 'F001', '01'], ['boleta', 'B001', '03'], ['nota_venta', 'NV01', 'NV'],
            ['nota_credito', 'BC01', '07'], ['nota_debito', 'BD01', '08'], ['guia_remision', 'T001', '09'],
        ];
        $hasCidCol = Schema::hasColumn('document_series', 'company_id');
        foreach ($defs as [$type, $serie, $sunat]) {
            $exists = DB::table('document_series')->where('document_type', $type)
                ->where('company_ruc', $e['ruc'])->exists();
            if ($exists) continue;
            $s = [
                'company_ruc' => $e['ruc'], 'company_name' => $e['razon_social'],
                'terminal_code' => null, 'document_type' => $type, 'sunat_code' => $sunat,
                'series' => $serie, 'next_number' => 1, 'padding' => 6,
                'is_default' => true, 'active' => true,
                'description' => 'Serie por defecto (provisioner)',
                'created_at' => $now, 'updated_at' => $now,
            ];
            if ($hasCidCol) $s['company_id'] = $cid;
            DB::table('document_series')->insert($s);
            $seriesCreadas++;
        }
    }

    // Desactivar la empresa semilla de la migración si quedó sin usuarios
    // (evita ambigüedad de tenant; espejo de cómo quedó en staging).
    $stray = DB::table('companies')->where('slug', 'pjg')->where('id', '!=', $cid)->first();
    $deactivated = false;
    if ($stray && !DB::table('users')->where('company_id', $stray->id)->exists()) {
        DB::table('companies')->where('id', $stray->id)->update(['is_active' => false]);
        $deactivated = true;
    }

    DB::table('users')->updateOrInsert(['email' => $a['email']], [
        'name'       => $a['name'] ?: ('Administrador ' . $e['nombre_comercial']),
        'email'      => $a['email'],
        'role'       => 'admin',
        'password'   => Hash::make($a['password']),
        'is_active'  => true,
        'company_id' => $cid,
        'created_at' => $now,
        'updated_at' => $now,
    ]);

    // Catálogos base: sin esto, crear un producto da 500 por FK (visto en boticaate)
    if (!DB::table('providers')->exists()) {
        $p = ['name' => 'PROVEEDOR GENERAL', 'created_at' => $now, 'updated_at' => $now];
        if (Schema::hasColumn('providers', 'company_id')) $p['company_id'] = $cid;
        DB::table('providers')->insert($p);
    }
    if (!DB::table('categories')->exists()) {
        foreach ($d['categorias_base'] as $cat) {
            $c = ['name' => $cat, 'created_at' => $now, 'updated_at' => $now];
            if (Schema::hasColumn('categories', 'company_id')) $c['company_id'] = $cid;
            DB::table('categories')->insert($c);
        }
    }

    echo '@@RESULT@@' . json_encode([
        'company_id' => (int) $cid,
        'alias_liberado' => (int) $freed,
        'pjg_desactivada' => $deactivated,
        'series_creadas' => $seriesCreadas,
    ]) . '@@FIN@@';
} catch (\Throwable $t) {
    echo '@@RESULT@@' . json_encode(['error' => $t->getMessage()]) . '@@FIN@@';
}
