<?php
namespace App\Models;
class SaleCreditNote extends BaseModel {
    protected $table = 'sale_credit_notes';
    protected $fillable = [
        'company_id','origin_type','sale_id','sale_invoice_id','sale_order_id','cash_session_id',
        'document_series_id','code','document_type','series','correlative','company_ruc','terminal_code',
        'reason_code','reason','operation_type','affects_stock','customer_name','customer_document',
        'reference_document_number','reference_document_type','reference_document_date',
        'base','igv','total','refund_method','refund_amount','refund_status',
        'status','sunat_status','cdr','cdr_json','greenter_mode','sunat_sent_at',
        'voided_at','void_reason','issued_by','notes',
    ];
    protected $casts = ['affects_stock'=>'boolean','base'=>'decimal:2','igv'=>'decimal:2','total'=>'decimal:2','refund_amount'=>'decimal:2','correlative'=>'integer','cdr_json'=>'array','sunat_sent_at'=>'datetime','voided_at'=>'datetime','reference_document_date'=>'date'];
    public function sale() { return $this->belongsTo(Sale::class); }
    public function items() { return $this->hasMany(SaleCreditNoteItem::class,'credit_note_id'); }
    public function issuedBy() { return $this->belongsTo(User::class,'issued_by'); }
}
