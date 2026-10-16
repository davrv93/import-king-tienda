<?php
namespace App\Models;
use Illuminate\Database\Eloquent\Model;
class InventoryTransferItem extends Model {
    protected $table = 'inventory_transfer_items';
    protected $fillable = ['transfer_id','product_id','source_lot_id','dest_lot_id','lot','qty'];
    protected $casts = ['qty'=>'decimal:2'];
    public function transfer() { return $this->belongsTo(InventoryTransfer::class); }
    public function product() { return $this->belongsTo(Product::class); }
}
