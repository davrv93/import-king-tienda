<?php
namespace App\Models;
class SaleInvoiceAdvanced extends BaseModel {
    protected $table = 'sale_invoices_advanced';
    protected $fillable = ['company_id','sale_order_id','code','document_type','series','correlative','company_ruc','terminal_code','customer_name','customer_document','invoice_policy','status','sunat_status','total','cdr','cdr_json','xml_path','pdf_path','greenter_mode','credit_note_total','debit_note_total','last_credit_note_code','last_debit_note_code','sunat_sent_at','voided_at','void_reason'];
    protected $casts = ['total'=>'decimal:2','credit_note_total'=>'decimal:2','debit_note_total'=>'decimal:2','correlative'=>'integer','cdr_json'=>'array','sunat_sent_at'=>'datetime','voided_at'=>'datetime'];
    public function saleOrder() { return $this->belongsTo(SaleOrderAdvanced::class,'sale_order_id'); }
}
