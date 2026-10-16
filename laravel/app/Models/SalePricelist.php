<?php
namespace App\Models;
class SalePricelist extends BaseModel {
    protected $table = 'sale_pricelists';
    protected $fillable = ['company_id','name','customer_type','currency','product_id','category_id','min_qty','discount_percent','price_override','valid_from','valid_until','season','rule','history_json','active'];
    protected $casts = ['min_qty'=>'decimal:2','discount_percent'=>'decimal:2','price_override'=>'decimal:2','active'=>'boolean','valid_from'=>'date','valid_until'=>'date','history_json'=>'array'];
    public function product() { return $this->belongsTo(Product::class); }
    public function category() { return $this->belongsTo(Category::class); }
}
