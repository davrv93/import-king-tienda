<?php
namespace App\Models;
class PurchaseReceipt extends BaseModel {
    protected $table = 'purchase_receipts';
    protected $fillable = ['company_id','purchase_order_id','code','status','received_at','quality_status','notes'];
    protected $casts = ['received_at'=>'datetime'];
    public function purchaseOrder() { return $this->belongsTo(PurchaseOrder::class); }
    public function items() { return $this->hasMany(PurchaseReceiptItem::class,'receipt_id'); }
    public function qualityChecks() { return $this->hasMany(PurchaseQualityCheck::class,'receipt_id'); }
}
