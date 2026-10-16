<?php
namespace App\Models;
class PurchaseOrderItem extends BaseModel {
    protected $table = 'purchase_order_items';
    protected $fillable = ['company_id','purchase_order_id','product_id','lot','expiry','qty','paid_qty','bonus_qty','cost','effective_unit_cost','temperature_received','status','line_type'];
    protected $casts = ['qty'=>'decimal:2','paid_qty'=>'decimal:2','bonus_qty'=>'decimal:2','cost'=>'decimal:2','effective_unit_cost'=>'decimal:4','temperature_received'=>'decimal:2','expiry'=>'date'];
    public function purchaseOrder() { return $this->belongsTo(PurchaseOrder::class); }
    public function product() { return $this->belongsTo(Product::class); }
}
