<?php
namespace App\Models;
use Illuminate\Database\Eloquent\Model;
class PurchaseReceiptItem extends Model {
    protected $table = 'purchase_receipt_items';
    protected $fillable = ['receipt_id','product_id','lot','expiry','ordered_qty','received_qty','accepted_qty','rejected_qty','temperature_received','warehouse_id','location_id','unit_cost','effective_unit_cost'];
    protected $casts = ['ordered_qty'=>'decimal:2','received_qty'=>'decimal:2','accepted_qty'=>'decimal:2','rejected_qty'=>'decimal:2','temperature_received'=>'decimal:2','unit_cost'=>'decimal:4','effective_unit_cost'=>'decimal:4','expiry'=>'date'];
    public function receipt() { return $this->belongsTo(PurchaseReceipt::class); }
    public function product() { return $this->belongsTo(Product::class); }
}
