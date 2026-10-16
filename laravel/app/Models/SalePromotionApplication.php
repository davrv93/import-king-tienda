<?php
namespace App\Models;
use Illuminate\Database\Eloquent\Model;
class SalePromotionApplication extends Model {
    protected $table = 'sale_promotion_applications';
    protected $fillable = ['sale_id','promotion_id','promotion_code','reward_type','discount_amount','details_json'];
    protected $casts = ['discount_amount'=>'decimal:2','details_json'=>'array'];
    public function sale() { return $this->belongsTo(Sale::class); }
    public function promotion() { return $this->belongsTo(SalePromotion::class); }
}
