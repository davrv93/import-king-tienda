<?php
namespace App\Models;
class SaleDebitNote extends BaseModel {
    protected $table = 'sale_debit_notes';
    protected $fillable = [
        'company_id','origin_type','sale_id','sale_invoice_id','sale_order_id',
        'document_series_id','code','document_type','series','correlative','company_ruc','terminal_code',
        'reason_code','reason','operation_type','customer_name','customer_document',
        'reference_document_number','reference_document_type','reference_document_date',
        'base','igv','total','status','sunat_status','cdr','cdr_json','greenter_mode',
        'sunat_sent_at','voided_at','void_reason','issued_by','notes',
    ];
    protected $casts = ['base'=>'decimal:2','igv'=>'decimal:2','total'=>'decimal:2','correlative'=>'integer','cdr_json'=>'array','sunat_sent_at'=>'datetime','voided_at'=>'datetime','reference_document_date'=>'date'];
    public function sale() { return $this->belongsTo(Sale::class); }
    public function items() { return $this->hasMany(SaleDebitNoteItem::class,'debit_note_id'); }
}
