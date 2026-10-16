<?php
namespace App\Models;
class SalePromotion extends BaseModel {
    protected $table = 'sale_promotions';
    protected $fillable = ['company_id','code','name','type','description','apply_mode','reward_type','scope_type','product_ids_json','category_ids_json','value','discount_percent','discount_amount','max_discount_amount','min_qty','min_amount','buy_qty','pay_qty','free_qty','bundle_price','valid_from','valid_until','status','max_uses','used_count','customer_limit','priority','stackable','auto_apply','requires_loyalty','loyalty_level','points_multiplier','notes','audit_json'];
    protected $casts = ['discount_percent'=>'decimal:2','discount_amount'=>'decimal:2','max_discount_amount'=>'decimal:2','min_qty'=>'decimal:2','min_amount'=>'decimal:2','buy_qty'=>'decimal:2','pay_qty'=>'decimal:2','free_qty'=>'decimal:2','bundle_price'=>'decimal:2','points_multiplier'=>'decimal:2','stackable'=>'boolean','auto_apply'=>'boolean','requires_loyalty'=>'boolean','max_uses'=>'integer','used_count'=>'integer','customer_limit'=>'integer','priority'=>'integer','valid_from'=>'date','valid_until'=>'date','product_ids_json'=>'array','category_ids_json'=>'array','audit_json'=>'array'];
    public function applications() { return $this->hasMany(SalePromotionApplication::class,'promotion_id'); }
}
