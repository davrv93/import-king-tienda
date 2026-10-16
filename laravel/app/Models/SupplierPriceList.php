<?php
namespace App\Models;
class SupplierPriceList extends BaseModel {
    protected $table = 'supplier_price_lists';
    protected $fillable = ['company_id','provider_id','product_id','supplier_sku','supplier_barcode','variant','min_qty','price','bonus_buy_qty','bonus_free_qty','effective_unit_cost','tax_included','volume_discount','lead_time_days','payment_terms','valid_from','valid_until','status','notes'];
    protected $casts = ['min_qty'=>'decimal:2','price'=>'decimal:2','bonus_buy_qty'=>'decimal:2','bonus_free_qty'=>'decimal:2','effective_unit_cost'=>'decimal:4','tax_included'=>'boolean','lead_time_days'=>'integer','valid_from'=>'date','valid_until'=>'date'];
    public function provider() { return $this->belongsTo(Provider::class); }
    public function product() { return $this->belongsTo(Product::class); }
}
