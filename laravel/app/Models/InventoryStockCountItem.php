<?php
namespace App\Models;
use Illuminate\Database\Eloquent\Model;
class InventoryStockCountItem extends Model {
    protected $table = 'inventory_stock_count_items';
    protected $fillable = ['stock_count_id','product_id','product_lot_id','lot','system_qty','counted_qty','difference_qty','action','notes'];
    protected $casts = ['system_qty'=>'decimal:2','counted_qty'=>'decimal:2','difference_qty'=>'decimal:2'];
    public function stockCount() { return $this->belongsTo(InventoryStockCount::class,'stock_count_id'); }
    public function product() { return $this->belongsTo(Product::class); }
}
