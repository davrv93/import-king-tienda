<?php
// Migración del inventario actual de Import King a lotes PEPS (docs/PLAN_TRABAJO_LOTES_PEPS.md, etapa 4).
//
// Hoy cada perfume tiene lotes «viejos» (sin lote de ingreso) con stock de relleno (10000 u).
// Con PEPS, esas capas son las más antiguas y se venderían primero: el lote nuevo no mostraría
// ninguna venta. Este script, en UNA transacción:
//   1. crea el lote «Inventario inicial» con el conteo físico real de Henrry;
//   2. deja en 0 las capas viejas, con un movimiento `ajuste_migracion_peps` en el kardex
//      (no se borra nada: las ventas pasadas siguen apuntando a esas capas);
//   3. confirma el lote: el stock real entra a la venta y se guarda la meta original.
//
// Entrada: un CSV con cabecera `producto,cantidad,costo_unitario,precio_esperado`
// (`producto` = id o nombre exacto; precio_esperado es opcional: si falta, el precio del catálogo).
// Un perfume con cantidad 0 queda agotado: no entra al lote.
//
// Uso (por defecto SOLO SIMULA y no escribe nada):
//   docker cp conteo.csv ik_tienda_backend:/tmp/conteo.csv
//   docker exec -e CONTEO=/tmp/conteo.csv -e FECHA=2026-11-30 ik_tienda_backend php artisan tinker despliegue-ik/migrar-lotes-peps.php
//   … revisar la salida …
//   docker exec -e CONTEO=/tmp/conteo.csv -e FECHA=2026-11-30 -e APLICAR=1 ik_tienda_backend php artisan tinker despliegue-ik/migrar-lotes-peps.php
//
// Antes de APLICAR: pg_dump de la base (ver DEPLOY / plan, punto de control PC-4) y fuera del horario de venta.

use App\Domain\Inventario\Dinero;
use App\Domain\Inventario\LoteOperaciones;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

$aplicar = getenv('APLICAR') === '1';
$ruta = getenv('CONTEO') ?: '';
$fecha = getenv('FECHA') ?: now()->toDateString();
$slug = getenv('EMPRESA') ?: 'import-king';

$cid = (int) DB::table('companies')->where('slug', $slug)->value('id');
if (! $cid) { echo "No existe la empresa {$slug}.\n"; return; }
if (! Schema::hasTable('lotes_ingreso')) { echo "Falta la migración 2026_11_26_000100_inventario_lotes_peps.\n"; return; }
if (! $ruta || ! is_readable($ruta)) { echo "Pasa el CSV del conteo en CONTEO=/ruta/conteo.csv\n"; return; }
if (DB::table('lotes_ingreso')->where('company_id', $cid)->where('nombre', 'Inventario inicial (migración PEPS)')->exists()) {
    echo "Ya hay un lote «Inventario inicial (migración PEPS)»: la migración ya se aplicó. No se hace nada.\n";
    return;
}

// ── Leer el conteo ──
$fh = fopen($ruta, 'r');
$cab = array_map(fn ($c) => strtolower(trim($c)), fgetcsv($fh, 0, ',', '"', '\\') ?: []);
foreach (['producto', 'cantidad', 'costo_unitario'] as $col) {
    if (! in_array($col, $cab, true)) { echo "Falta la columna «{$col}» en el CSV.\n"; return; }
}
$productos = DB::table('products')->where('company_id', $cid)->get(['id', 'name', 'price']);
$porNombre = $productos->keyBy(fn ($p) => mb_strtolower(trim($p->name)));
$porId = $productos->keyBy('id');
$items = []; $errores = []; $vistos = []; $enCero = [];
$n = 1;
while (($fila = fgetcsv($fh, 0, ',', '"', '\\')) !== false) {
    $n++;
    if (! array_filter($fila, fn ($v) => trim((string) $v) !== '')) continue;
    $f = array_combine($cab, array_pad($fila, count($cab), ''));
    $clave = trim($f['producto']);
    $p = ctype_digit($clave) ? $porId->get((int) $clave) : $porNombre->get(mb_strtolower($clave));
    if (! $p) { $errores[] = "fila {$n}: no encuentro el perfume «{$clave}»"; continue; }
    if (isset($vistos[$p->id])) { $errores[] = "fila {$n}: «{$p->name}» está repetido"; continue; }
    $vistos[$p->id] = true;
    $cant = trim($f['cantidad']);
    if (! ctype_digit($cant)) { $errores[] = "fila {$n}: cantidad «{$cant}» no es un entero"; continue; }
    if ((int) $cant === 0) { $enCero[$p->id] = true; continue; }
    $costo = str_replace(',', '.', trim($f['costo_unitario']));
    if (! is_numeric($costo) || (float) $costo <= 0) { $errores[] = "fila {$n}: costo «{$f['costo_unitario']}» inválido para {$p->name}"; continue; }
    $precio = str_replace(',', '.', trim($f['precio_esperado'] ?? ''));
    $items[] = ['product_id' => (int) $p->id, 'nombre' => $p->name, 'cantidad' => (int) $cant, 'costo_unitario' => round((float) $costo, 2),
        'precio_esperado' => is_numeric($precio) ? round((float) $precio, 2) : (float) $p->price];
}
fclose($fh);
if ($errores) { echo "El CSV tiene errores; no se hace nada:\n  - " . implode("\n  - ", $errores) . "\n"; return; }
if (! $items) { echo "El CSV no tiene ningún perfume con cantidad.\n"; return; }

// ── Capas viejas que se dejan en 0 ──
$viejas = DB::table('product_lots as pl')->join('products as p', 'p.id', '=', 'pl.product_id')
    ->where('p.company_id', $cid)->whereNull('pl.lote_ingreso_id')->where('pl.qty_available', '>', 0)
    ->get(['pl.id', 'pl.product_id', 'pl.lot', 'pl.qty_available', 'pl.cost', 'p.name']);
$sucursales = Schema::hasTable('product_stock')
    ? DB::table('product_stock')->where('company_id', $cid)->distinct()->pluck('branch_id')->all() : [];
if (count($sucursales) > 1) {
    echo "La empresa lleva stock en " . count($sucursales) . " sucursales. Este script asume una sola: revísalo antes de migrar.\n";
    return;
}

// ── Informe ──
$viejoPor = $viejas->groupBy('product_id')->map(fn ($g) => (int) $g->sum(fn ($l) => Dinero::q($l->qty_available)));
$inv = 0; $venta = 0;
printf("%-32s %10s %10s %10s %12s\n", 'Perfume', 'Stock hoy', 'Conteo', 'Costo', 'Inversión');
foreach ($items as $it) {
    $inv += $it['cantidad'] * Dinero::c($it['costo_unitario']);
    $venta += $it['cantidad'] * Dinero::c($it['precio_esperado']);
    printf("%-32s %10d %10d %10.2f %12.2f\n", mb_substr($it['nombre'], 0, 32), $viejoPor[$it['product_id']] ?? 0, $it['cantidad'], $it['costo_unitario'], $it['cantidad'] * $it['costo_unitario']);
}
$sinConteo = $viejoPor->keys()->diff(array_column($items, 'product_id'));
foreach ($sinConteo as $pid) {
    printf("%-32s %10d %10s   ← %s\n", mb_substr($porId[$pid]->name ?? $pid, 0, 32), $viejoPor[$pid], '0', isset($enCero[$pid]) ? 'conteo 0: queda agotado' : 'SIN FILA en el CSV: queda agotado');
}
echo str_repeat('-', 78) . "\n";
printf("Perfumes en el lote: %d · unidades: %d · inversión: S/ %s · venta esperada: S/ %s\n",
    count($items), array_sum(array_column($items, 'cantidad')), Dinero::txt($inv), Dinero::txt($venta));
printf("Capas viejas que quedan en 0: %d (suman %d unidades)\n", $viejas->count(), $viejoPor->sum());

if (! $aplicar) {
    echo "\nSIMULACIÓN: no se escribió nada. Para aplicar, repite con APLICAR=1 (después del pg_dump).\n";
    return;
}

// ── Aplicar ──
$admin = DB::table('users')->where('company_id', $cid)->where('role', 'admin')->orderBy('id')->first(['id', 'name']);
$op = new LoteOperaciones($cid, count($sucursales) === 1 ? (int) $sucursales[0] : null, $admin->id ?? null, 'Migración PEPS', null);
$loteId = DB::transaction(function () use ($op, $items, $viejas, $fecha, $cid, $sucursales, $admin) {
    $id = $op->crear([
        'nombre' => 'Inventario inicial (migración PEPS)',
        'fecha_ingreso' => $fecha,
        'observaciones' => 'Conteo físico al ' . $fecha . '. Las capas anteriores quedaron en 0 con ajuste_migracion_peps.',
        'items' => array_map(fn ($i) => array_intersect_key($i, array_flip(['product_id', 'cantidad', 'costo_unitario', 'precio_esperado'])), $items),
    ]);
    foreach ($viejas as $l) {
        $q = Dinero::q($l->qty_available);
        DB::table('inventory_movements')->insert(array_intersect_key([
            'company_id' => $cid, 'product_id' => $l->product_id, 'product_lot_id' => $l->id, 'lot' => $l->lot,
            'type' => 'ajuste_migracion_peps', 'qty' => -$q, 'unit_cost' => $l->cost ?? 0, 'unit_price' => 0,
            'source_type' => 'lote_ingreso', 'source_id' => $id, 'user_id' => $admin->id ?? null,
            'notes' => 'Migración a lotes PEPS: el stock real pasa al lote de inventario inicial',
            'created_at' => now(), 'updated_at' => now(),
        ], array_flip(Schema::getColumnListing('inventory_movements'))));
        DB::table('product_lots')->where('id', $l->id)->update(['qty_available' => 0, 'stock' => 0, 'updated_at' => now()]);
    }
    // Perfumes sin fila en el CSV: su stock queda en 0 (confirmar() solo resincroniza los del lote).
    foreach ($viejas->pluck('product_id')->unique()->diff(array_column($items, 'product_id')) as $pid) {
        DB::table('products')->where('id', $pid)->update(['stock' => (float) DB::table('product_lots')->where('product_id', $pid)->sum('qty_available'), 'updated_at' => now()]);
    }
    // La pivote de la sucursal (si existe) parte de cero: confirmar() le suma el conteo.
    if (count($sucursales) === 1) {
        DB::table('product_stock')->where('company_id', $cid)->update(['stock' => 0, 'updated_at' => now()]);
    }
    $op->confirmar($id);

    return $id;
});
$codigo = DB::table('lotes_ingreso')->where('id', $loteId)->value('codigo');
echo "\nAPLICADO: lote {$codigo} (id {$loteId}) confirmado. Revisa Inventario → Lotes y compara el stock de cada perfume con el conteo.\n";
