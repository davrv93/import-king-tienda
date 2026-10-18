<?php
// Crea en el catálogo (marca Armaf) los dos perfumes vendidos en Tumisoft que no existían aquí
// y enlaza sus líneas de venta. Stock 0 y ocultos en la tienda web. Idempotente.
use Illuminate\Support\Facades\DB;
$cid = (int) DB::table('companies')->where('slug', 'import-king')->value('id');
$armaf = (int) DB::table('categories')->where('company_id', $cid)->where('name', 'Armaf')->value('id');
$molde = DB::table('products')->where('company_id', $cid)->where('category_id', $armaf)->where('name', 'like', 'Odyssey%')->orderBy('id')->first();
$perfumes = [
  ['venta' => 'Odyssey Aqua Eau de Parfum 100 ml', 'nombre' => 'Odyssey Aqua', 'precio' => 94],
  ['venta' => 'Eter Arabian Sky Eau de Parfum 100 ml', 'nombre' => 'Eter Arabian Sky', 'precio' => 125],
];
DB::transaction(function () use ($cid, $armaf, $molde, $perfumes) {
  foreach ($perfumes as $p) {
    $id = DB::table('products')->where('company_id', $cid)->where('name', $p['nombre'])->value('id');
    if (! $id) {
      $fila = (array) $molde;
      unset($fila['id']);
      foreach (['code', 'barcode', 'image_path', 'digemid_code', 'sku'] as $k) if (array_key_exists($k, $fila)) $fila[$k] = null;
      $at = json_decode((string) ($fila['atributos'] ?? ''), true) ?: [];
      $at['publicado'] = false; $at['destacado'] = false; $at['fotos'] = []; $at['descripcion'] = '';
      $fila = array_merge($fila, [
        'name' => $p['nombre'], 'price' => $p['precio'], 'stock' => 0, 'category_id' => $armaf,
        'manufacturer' => 'Armaf', 'atributos' => json_encode($at, JSON_UNESCAPED_UNICODE),
        'created_at' => now(), 'updated_at' => now(),
      ]);
      $id = DB::table('products')->insertGetId($fila);
      if (array_key_exists('code', $fila)) DB::table('products')->where('id', $id)->update(['code' => 'IK-' . $id]);
      echo "creado {$p['nombre']} #{$id}\n";
    }
    $n = DB::table('sale_items')->whereNull('product_id')->where('product_name', $p['venta'])
      ->whereIn('sale_id', DB::table('sales')->where('company_id', $cid)->select('id'))->update(['product_id' => $id]);
    echo "{$p['nombre']}: {$n} líneas enlazadas\n";
  }
});
