<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Support\GlobalSetting;
use App\Support\StockRiesgo;
use Illuminate\Http\Request;

/** Configuración del criterio de "riesgo de stock" (umbral % y sin-lote). */
class StockRiesgoController extends Controller
{
    private function cid(): int
    {
        $t = app()->has('tenant') ? app('tenant') : null;

        return (int) ($t->id ?? 0);
    }

    public function config()
    {
        return response()->json(StockRiesgo::cfg($this->cid()));
    }

    public function save(Request $request)
    {
        $cid = $this->cid();
        if (! $cid) return response()->json(['message' => 'Sin compañía activa.'], 403);

        $pct = (int) $request->input('pct', 100);
        if ($pct < 10 || $pct > 200) {
            return response()->json(['message' => 'El umbral debe estar entre 10% y 200%.'], 422);
        }
        $sinLote = $request->boolean('incluir_sin_lote');

        GlobalSetting::set("stockriesgo.c{$cid}.pct", (string) $pct);
        GlobalSetting::set("stockriesgo.c{$cid}.sin_lote", $sinLote ? '1' : '0');

        return response()->json(['ok' => true] + StockRiesgo::cfg($cid));
    }
}
