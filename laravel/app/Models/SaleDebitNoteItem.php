<?php
namespace App\Models;
use Illuminate\Database\Eloquent\Model;
class SaleDebitNoteItem extends Model {
    protected $table = 'sale_debit_note_items';
    protected $fillable = ['debit_note_id','sale_item_id','sale_order_item_id','product_id','product_lot_id','product_name','lot','sanitary_registry','qty','unit_price','base','igv','total'];
    protected $casts = ['qty'=>'decimal:2','unit_price'=>'decimal:2','base'=>'decimal:2','igv'=>'decimal:2','total'=>'decimal:2'];
    public function debitNote() { return $this->belongsTo(SaleDebitNote::class); }
}
