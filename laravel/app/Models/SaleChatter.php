<?php
namespace App\Models;
use Illuminate\Database\Eloquent\Model;
class SaleChatter extends Model {
    protected $table = 'sale_chatter';
    protected $fillable = ['quotation_id','sale_order_id','type','message','user_id'];
    public function user() { return $this->belongsTo(User::class); }
    public function quotation() { return $this->belongsTo(SaleQuotation::class); }
    public function saleOrder() { return $this->belongsTo(SaleOrderAdvanced::class,'sale_order_id'); }
}
