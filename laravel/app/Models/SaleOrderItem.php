<?php
namespace App\Models;
use Illuminate\Database\Eloquent\Model;
class SaleOrderItem extends Model {
    protected $table = 'sale_order_items';
    protected $fillable = ['sale_order_id','product_id','product_name','qty','reserved_qty','delivered_qty','unit_price','total','lots_json'];
    protected $casts = ['qty'=>'decimal:2','reserved_qty'=>'decimal:2','delivered_qty'=>'decimal:2','unit_price'=>'decimal:2','total'=>'decimal:2','lots_json'=>'array'];
    public function saleOrder() { return $this->belongsTo(SaleOrderAdvanced::class,'sale_order_id'); }
    public function product() { return $this->belongsTo(Product::class); }
}
