<?php
namespace App\Models;
use Illuminate\Database\Eloquent\Model;
class PurchaseRfqItem extends Model {
    protected $table = 'purchase_rfq_items';
    protected $fillable = ['rfq_id','product_id','qty','target_price','quoted_price','bonus_buy_qty','bonus_free_qty','effective_unit_cost','supplier_sku','delivery_days'];
    protected $casts = ['qty'=>'decimal:2','target_price'=>'decimal:2','quoted_price'=>'decimal:2','bonus_buy_qty'=>'decimal:2','bonus_free_qty'=>'decimal:2','effective_unit_cost'=>'decimal:4','delivery_days'=>'integer'];
    public function rfq() { return $this->belongsTo(PurchaseRfq::class); }
    public function product() { return $this->belongsTo(Product::class); }
}
