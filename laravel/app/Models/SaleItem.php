<?php
namespace App\Models;
class SaleItem extends BaseModel {
    protected $table = 'sale_items';
    protected $fillable = ['company_id','sale_id','product_id','product_lot_id','product_name','lot','sanitary_registry','qty','unit_price','gross_total','discount_amount','net_unit_price','total','promotion_details_json'];
    protected $casts = ['qty'=>'decimal:2','unit_price'=>'decimal:2','gross_total'=>'decimal:2','discount_amount'=>'decimal:2','net_unit_price'=>'decimal:6','total'=>'decimal:2','promotion_details_json'=>'array'];
    public function sale() { return $this->belongsTo(Sale::class); }
    public function product() { return $this->belongsTo(Product::class); }
    public function productLot() { return $this->belongsTo(ProductLot::class); }
}
