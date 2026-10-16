<?php
namespace App\Models;
class InventoryScrap extends BaseModel {
    protected $table = 'inventory_scraps';
    protected $fillable = ['company_id','code','product_id','product_lot_id','lot','warehouse_id','location_id','scrap_location_id','qty','reason','responsible','status','posted_by','posted_at','notes'];
    protected $casts = ['qty'=>'decimal:2','posted_at'=>'datetime'];
    public function product() { return $this->belongsTo(Product::class); }
}
