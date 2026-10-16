<?php
namespace App\Models;
class SaleOrderAdvanced extends BaseModel {
    protected $table = 'sale_orders_advanced';
    protected $fillable = ['company_id','quotation_id','so_number','customer_name','customer_document','customer_email','address','status','invoice_policy','stock_reserved','delivery_status','invoice_status','payment_status','total','margin','salesperson','items_json','reserved_at','delivered_at','cancelled_at','cancel_reason'];
    protected $casts = ['total'=>'decimal:2','margin'=>'decimal:2','stock_reserved'=>'boolean','items_json'=>'array','reserved_at'=>'datetime','delivered_at'=>'datetime','cancelled_at'=>'datetime'];
    public function quotation() { return $this->belongsTo(SaleQuotation::class); }
    public function items() { return $this->hasMany(SaleOrderItem::class,'sale_order_id'); }
    public function deliveries() { return $this->hasMany(SaleDeliveryAdvanced::class,'sale_order_id'); }
    public function invoices() { return $this->hasMany(SaleInvoiceAdvanced::class,'sale_order_id'); }
    public function chatter() { return $this->hasMany(SaleChatter::class,'sale_order_id'); }
}
