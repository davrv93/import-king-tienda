<?php

use Illuminate\Database\Seeder;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

class InventoryLogisticsSeeder extends Seeder
{
    public function run()
    {
        $now = now();
        if (!Schema::hasTable('warehouses')) return;

        $warehouses = [
            ['code'=>'ALM-PRINCIPAL','name'=>'Almacén principal','type'=>'almacen','status'=>'activo','notes'=>'Zona principal de recepción y reserva.'],
            ['code'=>'BOTICA-SALA','name'=>'Sala de venta','type'=>'venta','status'=>'activo','notes'=>'Vitrina y anaqueles de dispensación.'],
            ['code'=>'REFRIGERADO','name'=>'Cámara refrigerada','type'=>'frio','status'=>'activo','notes'=>'Cadena de frío 2°C a 8°C.'],
            ['code'=>'CUARENTENA','name'=>'Cuarentena / observados','type'=>'calidad','status'=>'activo','notes'=>'Lotes bloqueados, rechazados o en revisión DIGEMID.'],
        ];
        foreach ($warehouses as $w) {
            $w['created_at'] = $now; $w['updated_at'] = $now;
            DB::table('warehouses')->updateOrInsert(['code'=>$w['code']], $w);
        }

        $principal = DB::table('warehouses')->where('code','ALM-PRINCIPAL')->value('id');
        $sala = DB::table('warehouses')->where('code','BOTICA-SALA')->value('id');
        $frio = DB::table('warehouses')->where('code','REFRIGERADO')->value('id');
        $cuar = DB::table('warehouses')->where('code','CUARENTENA')->value('id');
        $locations = [
            ['warehouse_id'=>$principal,'code'=>'A1-R1','name'=>'Rack A1 nivel 1','zone'=>'A','type'=>'rack','cold_chain'=>false],
            ['warehouse_id'=>$principal,'code'=>'B1-R1','name'=>'Rack B1 alta rotación','zone'=>'B','type'=>'rack','cold_chain'=>false],
            ['warehouse_id'=>$sala,'code'=>'VIT-01','name'=>'Vitrina principal','zone'=>'Sala','type'=>'vitrina','cold_chain'=>false],
            ['warehouse_id'=>$frio,'code'=>'FRIO-01','name'=>'Refrigeradora 01','zone'=>'Frío','type'=>'refrigerado','cold_chain'=>true,'temperature_min'=>2,'temperature_max'=>8],
            ['warehouse_id'=>$cuar,'code'=>'Q-01','name'=>'Estante cuarentena','zone'=>'Calidad','type'=>'cuarentena','cold_chain'=>false],
        ];
        foreach ($locations as $l) {
            $l['status'] = 'activo'; $l['created_at'] = $now; $l['updated_at'] = $now;
            DB::table('warehouse_locations')->updateOrInsert(['warehouse_id'=>$l['warehouse_id'], 'code'=>$l['code']], $l);
        }

        if (Schema::hasTable('product_lots')) {
            $mainLoc = DB::table('warehouse_locations')->where('code','A1-R1')->first();
            $fastLoc = DB::table('warehouse_locations')->where('code','VIT-01')->first();
            $coldLoc = DB::table('warehouse_locations')->where('code','FRIO-01')->first();
            $lots = DB::table('product_lots')->orderBy('id')->get();
            foreach ($lots as $lot) {
                $prod = DB::table('products')->where('id', $lot->product_id)->first();
                $loc = $mainLoc;
                if ($prod && isset($prod->cold_chain) && $prod->cold_chain) $loc = $coldLoc;
                elseif ($prod && isset($prod->stock) && $prod->stock < 40) $loc = $fastLoc;
                $data = ['updated_at'=>$now];
                if (Schema::hasColumn('product_lots','warehouse_id')) $data['warehouse_id'] = $loc ? $loc->warehouse_id : null;
                if (Schema::hasColumn('product_lots','location_id')) $data['location_id'] = $loc ? $loc->id : null;
                if (Schema::hasColumn('product_lots','quality_status') && !isset($lot->quality_status)) $data['quality_status'] = 'aprobado';
                DB::table('product_lots')->where('id',$lot->id)->update($data);
            }
        }
    }
}
