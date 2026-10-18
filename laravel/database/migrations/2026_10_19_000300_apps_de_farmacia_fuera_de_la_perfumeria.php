<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Import King es una tienda de perfumes: su tienda de Aplicaciones no debe
 * ofrecer apps que solo sirven a una botica. Se usa el mecanismo que ya
 * existe (columna core_apps.vertical, ver 2026_09_03_000100): una app con
 * vertical 'farmacia' solo la ve una empresa de giro farmacia; la perfumería
 * ve únicamente las 'global'.
 *
 * No desinstala ni borra nada: solo cambia en qué giro aparece cada app en el
 * catálogo. Rutas, instalaciones y candados siguen como estaban.
 */
return new class extends Migration
{
    /** Apps globales que en realidad son de botica (DIGEMID, RENIPRESS, competencia de farmacias). */
    private const NUEVAS = [
        'impulso-360',      // ¿conviene abrir una botica aquí? (RENIPRESS, DIGEMID, MINSA)
        'market-prices',    // precios de boticas del distrito (Observatorio DIGEMID)
        'zona-360',         // jugadas con precios DIGEMID, IPRESS y denuncias PNP
        'geomarket',        // competencia = farmacias por radio, demanda de salud
        'geomarket-google', // rivales = farmacias de Google Maps
    ];

    /**
     * Ya eran 'farmacia' desde 2026_09_03; se reafirman por si alguna base las
     * tiene como 'global'. historia-clinica no está en el catálogo semilla,
     * pero si alguna base la tiene, también es de botica.
     */
    private const YA_DE_FARMACIA = ['equivalencias', 'pharma-search', 'digital-prescription', 'historia-clinica'];

    public function up(): void
    {
        if (! Schema::hasTable('core_apps') || ! Schema::hasColumn('core_apps', 'vertical')) return;
        DB::table('core_apps')
            ->whereIn('slug', array_merge(self::NUEVAS, self::YA_DE_FARMACIA))
            ->update(['vertical' => 'farmacia']);
    }

    public function down(): void
    {
        if (! Schema::hasTable('core_apps') || ! Schema::hasColumn('core_apps', 'vertical')) return;
        // Solo devuelve a 'global' las que esta migración movió; las otras ya
        // eran de farmacia por la migración anterior.
        DB::table('core_apps')->whereIn('slug', self::NUEVAS)->update(['vertical' => 'global']);
    }
};
