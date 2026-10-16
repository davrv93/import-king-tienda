<?php
namespace App\Models;
use Illuminate\Database\Eloquent\Model;
class SaleCreditNoteItem extends Model {
    protected $table = 'sale_credit_note_items';
    protected $fillable = ['credit_note_id','sale_item_id','sale_order_item_id','product_id','product_lot_id','product_name','lot','sanitary_registry','qty','unit_price','base','igv','total'];
    protected $casts = ['qty'=>'decimal:2','unit_price'=>'decimal:2','base'=>'decimal:2','igv'=>'decimal:2','total'=>'decimal:2'];
    public function creditNote() { return $this->belongsTo(SaleCreditNote::class); }
    public function product() { return $this->belongsTo(Product::class); }
}
