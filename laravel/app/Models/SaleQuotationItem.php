<?php
namespace App\Models;
use Illuminate\Database\Eloquent\Model;
class SaleQuotationItem extends Model {
    protected $table = 'sale_quotation_items';
    protected $fillable = ['quotation_id','product_id','product_name','qty','unit_price','discount_percent','total','optional_suggestion'];
    protected $casts = ['qty'=>'decimal:2','unit_price'=>'decimal:2','discount_percent'=>'decimal:2','total'=>'decimal:2'];
    public function quotation() { return $this->belongsTo(SaleQuotation::class); }
    public function product() { return $this->belongsTo(Product::class); }
}
