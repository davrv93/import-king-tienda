<?php
namespace App\Models;
class InventoryMovement extends BaseModel {
    protected $table = 'inventory_movements';
    protected $fillable = ['company_id','product_id','product_lot_id','lot','type','qty','unit_cost','unit_price','source_type','source_id','user_id','notes'];
    protected $casts = ['qty'=>'decimal:2','unit_cost'=>'decimal:2','unit_price'=>'decimal:2'];
    public function product() { return $this->belongsTo(Product::class); }
    public function user() { return $this->belongsTo(User::class); }
}
