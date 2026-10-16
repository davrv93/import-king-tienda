<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * La compañía "pjg" (la principal, sin subdominio propio) vive en el
 * dominio raíz en vez de un subdominio como las demás. Sin domain_alias,
 * el login "genérico" del dominio principal redirigiría a sus propios
 * usuarios a un subdominio "pjg.pjgfactsalud.com.pe" que no existe.
 */
return new class extends Migration
{
    public function up(): void
    {
        if (! Schema::hasTable('companies')) return;

        DB::table('companies')
            ->where('slug', 'pjg')
            ->whereNull('domain_alias')
            ->update(['domain_alias' => 'pjgfactsalud.com.pe']);
    }

    public function down(): void
    {
        if (! Schema::hasTable('companies')) return;

        DB::table('companies')
            ->where('slug', 'pjg')
            ->where('domain_alias', 'pjgfactsalud.com.pe')
            ->update(['domain_alias' => null]);
    }
};
