<?php
namespace App\Models;
class PurchaseOrder extends BaseModel {
    protected $table = 'purchase_orders';
    protected $fillable = ['company_id','code','provider_id','user_id','rfq_id','invoice','document_type','date','due_date','payment_method','payment_terms','status','billing_policy','tracking_status','expected_delivery_date','lead_time_days','dropshipping','ship_to_customer','match_status','total','received_total','pending_total','approved_by','approved_at','cancelled_at','cancel_reason','closed_at','notes'];
    protected $casts = ['total'=>'decimal:2','received_total'=>'decimal:2','pending_total'=>'decimal:2','dropshipping'=>'boolean','date'=>'date','due_date'=>'date','expected_delivery_date'=>'date','approved_at'=>'datetime','cancelled_at'=>'datetime','closed_at'=>'datetime'];
    public function provider() { return $this->belongsTo(Provider::class); }
    public function user() { return $this->belongsTo(User::class); }
    public function rfq() { return $this->belongsTo(PurchaseRfq::class,'rfq_id'); }
    public function items() { return $this->hasMany(PurchaseOrderItem::class); }
    public function receipts() { return $this->hasMany(PurchaseReceipt::class); }
    public function trackingEvents() { return $this->hasMany(PurchaseOrderTrackingEvent::class); }
    public function supplierBills() { return $this->hasMany(SupplierBill::class); }
}
