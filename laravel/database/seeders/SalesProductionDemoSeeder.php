<?php
use Illuminate\Database\Seeder;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

class SalesProductionDemoSeeder extends Seeder
{
    public function run()
    {
        if (!Schema::hasTable('products')) return;
        $now = now();
        $products = DB::table('products')->orderBy('id')->limit(16)->get();
        foreach ($products as $product) {
            if (Schema::hasTable('product_lots')) {
                $lotCode = $product->lot ?: ('LOT-SEED-'.$product->id);
                $existing = DB::table('product_lots')->where('product_id',$product->id)->where(function($q) use($lotCode){
                    if (Schema::hasColumn('product_lots','lot')) $q->where('lot',$lotCode);
                    if (Schema::hasColumn('product_lots','lot_number')) $q->orWhere('lot_number',$lotCode);
                })->first();
                $qty = max(10, (int)$product->stock);
                $data = ['product_id'=>$product->id,'updated_at'=>$now];
                if (Schema::hasColumn('product_lots','lot')) $data['lot']=$lotCode;
                if (Schema::hasColumn('product_lots','lot_number')) $data['lot_number']=$lotCode;
                if (Schema::hasColumn('product_lots','batch_code')) $data['batch_code']=$lotCode;
                if (Schema::hasColumn('product_lots','expiry')) $data['expiry']=$product->expiry ?: date('Y-m-d', strtotime('+18 months'));
                if (Schema::hasColumn('product_lots','expiry_date')) $data['expiry_date']=$product->expiry ?: date('Y-m-d', strtotime('+18 months'));
                if (Schema::hasColumn('product_lots','stock')) $data['stock']=$qty;
                if (Schema::hasColumn('product_lots','qty')) $data['qty']=$qty;
                if (Schema::hasColumn('product_lots','qty_available')) $data['qty_available']=$qty;
                if (Schema::hasColumn('product_lots','qty_reserved')) $data['qty_reserved']=0;
                if (Schema::hasColumn('product_lots','cost')) $data['cost']=$product->cost;
                if (Schema::hasColumn('product_lots','price')) $data['price']=$product->price;
                if (Schema::hasColumn('product_lots','location')) $data['location']=$product->location;
                if (Schema::hasColumn('product_lots','status')) $data['status']='ok';
                if (Schema::hasColumn('product_lots','quality_status')) $data['quality_status']='aprobado';
                if (!$existing) { $data['created_at']=$now; DB::table('product_lots')->insert($data); }
                else { DB::table('product_lots')->where('id',$existing->id)->update($data); }
            }
        }

        if (Schema::hasTable('sale_pricelists')) {
            DB::table('sale_pricelists')->updateOrInsert(['name'=>'Minorista API'], ['customer_type'=>'General','currency'=>'PEN','min_qty'=>1,'discount_percent'=>0,'rule'=>'Precio base POS desde API','active'=>true,'valid_from'=>date('Y-m-d'),'valid_until'=>date('Y-m-d',strtotime('+6 months')),'created_at'=>$now,'updated_at'=>$now]);
            DB::table('sale_pricelists')->updateOrInsert(['name'=>'Mayorista botiquines API'], ['customer_type'=>'Empresa','currency'=>'PEN','min_qty'=>50,'discount_percent'=>8,'rule'=>'Descuento por volumen desde API','active'=>true,'valid_from'=>date('Y-m-d'),'valid_until'=>date('Y-m-d',strtotime('+6 months')),'created_at'=>$now,'updated_at'=>$now]);
        }
        if (Schema::hasTable('sale_promotions')) {
            DB::table('sale_promotions')->updateOrInsert(['code'=>'BOTI10'], ['type'=>'coupon','description'=>'10% en botiquín empresarial','value'=>'10%','discount_percent'=>10,'valid_from'=>date('Y-m-d'),'valid_until'=>date('Y-m-d',strtotime('+45 days')),'status'=>'activo','max_uses'=>100,'used_count'=>0,'created_at'=>$now,'updated_at'=>$now]);
        }
        if (Schema::hasTable('sale_quotations') && Schema::hasTable('sale_quotation_items')) {
            $p1 = $products->first(); $p2 = $products->slice(1,1)->first();
            if ($p1) {
                $qid = DB::table('sale_quotations')->where('code','COT-SEED-0001')->value('id');
                if (!$qid) {
                    $qid = DB::table('sale_quotations')->insertGetId(['code'=>'COT-SEED-0001','customer_name'=>'Clínica San Miguel','customer_document'=>'20600011122','customer_email'=>'compras@clinicasm.test','template'=>'Botica institucional','status'=>'enviada','valid_until'=>date('Y-m-d',strtotime('+30 days')),'subtotal'=>0,'discount'=>0,'igv'=>0,'total'=>0,'signed'=>false,'paid'=>false,'portal_token'=>\Illuminate\Support\Str::random(40),'notes'=>'Seed backend de cotización.','source_channel'=>'web','created_at'=>$now,'updated_at'=>$now]);
                }
                DB::table('sale_quotation_items')->where('quotation_id',$qid)->delete();
                $subtotal = 0;
                foreach ([$p1,$p2] as $prod) {
                    if (!$prod) continue;
                    $qty = $prod->id === $p1->id ? 25 : 10;
                    $unit = (float)$prod->price;
                    $subtotal += $qty*$unit;
                    DB::table('sale_quotation_items')->insert(['quotation_id'=>$qid,'product_id'=>$prod->id,'product_name'=>$prod->name,'qty'=>$qty,'unit_price'=>$unit,'discount_percent'=>0,'total'=>$qty*$unit,'optional_suggestion'=>'Sugerencia generada desde API seed.','created_at'=>$now,'updated_at'=>$now]);
                }
                DB::table('sale_quotations')->where('id',$qid)->update(['subtotal'=>$subtotal,'igv'=>$subtotal*0.18,'total'=>$subtotal*1.18,'updated_at'=>$now]);
            }
        }
        if (Schema::hasTable('sale_subscriptions')) {
            DB::table('sale_subscriptions')->updateOrInsert(['code'=>'SUB-SEED-0001'], ['customer_name'=>'Gimnasio Vida Sana','plan'=>'Botiquín mensual','frequency'=>'mensual','next_invoice'=>date('Y-m-d',strtotime('+1 month')),'amount'=>350,'status'=>'activo','created_at'=>$now,'updated_at'=>$now]);
        }
    }
}
