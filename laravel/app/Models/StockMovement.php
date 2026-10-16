<?php
namespace App\Models;
class StockMovement extends BaseModel {
    protected $table = 'stock_movements';
    protected $fillable = ['company_id','product_id','lot','movement_type','qty','unit_cost','reference_type','reference_id','notes'];
    protected $casts = ['qty'=>'decimal:2','unit_cost'=>'decimal:2'];
    public function product() { return $this->belongsTo(Product::class); }
}
