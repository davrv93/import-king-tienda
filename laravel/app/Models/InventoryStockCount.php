<?php
namespace App\Models;
class InventoryStockCount extends BaseModel {
    protected $table = 'inventory_stock_counts';
    protected $fillable = ['company_id','code','warehouse_id','location_id','status','created_by','posted_at','notes'];
    protected $casts = ['posted_at'=>'datetime'];
    public function items() { return $this->hasMany(InventoryStockCountItem::class,'stock_count_id'); }
}
