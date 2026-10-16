<?php
namespace App\Models;
class PurchaseRfq extends BaseModel {
    protected $table = 'purchase_rfqs';
    protected $fillable = ['company_id','tender_id','provider_id','code','title','status','sent_at','responded_at','awarded_at','cancelled_at','valid_until','total','lead_time_days','payment_terms','email_to','notes','cancel_reason','response_notes'];
    protected $casts = ['total'=>'decimal:2','lead_time_days'=>'integer','valid_until'=>'date','sent_at'=>'datetime','responded_at'=>'datetime','awarded_at'=>'datetime','cancelled_at'=>'datetime'];
    public function provider() { return $this->belongsTo(Provider::class); }
    public function tender() { return $this->belongsTo(PurchaseTender::class); }
    public function items() { return $this->hasMany(PurchaseRfqItem::class,'rfq_id'); }
    public function purchaseOrders() { return $this->hasMany(PurchaseOrder::class,'rfq_id'); }
}
