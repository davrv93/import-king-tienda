<?php
namespace App\Models;
class InventoryTransfer extends BaseModel {
    protected $table = 'inventory_transfers';
    protected $fillable = ['company_id','code','from_warehouse_id','to_warehouse_id','from_location_id','to_location_id','status','created_by','posted_at','notes'];
    protected $casts = ['posted_at'=>'datetime'];
    public function items() { return $this->hasMany(InventoryTransferItem::class,'transfer_id'); }
    public function createdBy() { return $this->belongsTo(User::class,'created_by'); }
}
