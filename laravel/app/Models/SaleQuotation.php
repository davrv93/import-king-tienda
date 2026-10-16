<?php
namespace App\Models;
class SaleQuotation extends BaseModel {
    protected $table = 'sale_quotations';
    protected $fillable = ['company_id','code','customer_name','customer_email','customer_document','template','status','valid_until','subtotal','discount','igv','total','signed','signed_at','paid','paid_at','portal_token','source_channel','sent_at','cancelled_at','cancel_reason','notes'];
    protected $casts = ['subtotal'=>'decimal:2','discount'=>'decimal:2','igv'=>'decimal:2','total'=>'decimal:2','signed'=>'boolean','paid'=>'boolean','valid_until'=>'date','signed_at'=>'datetime','paid_at'=>'datetime','sent_at'=>'datetime','cancelled_at'=>'datetime'];
    public function items() { return $this->hasMany(SaleQuotationItem::class,'quotation_id'); }
    public function orders() { return $this->hasMany(SaleOrderAdvanced::class,'quotation_id'); }
    public function chatter() { return $this->hasMany(SaleChatter::class,'quotation_id'); }
}
