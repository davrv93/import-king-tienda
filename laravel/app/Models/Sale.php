<?php
namespace App\Models;
class Sale extends BaseModel {
    protected $table = 'sales';
    protected $fillable = [
        'company_id','cash_session_id','user_id','document_series_id','number','series','correlative',
        'document_type','company_ruc','terminal_code','customer_id','customer_name','customer_document',
        'payment_method','mixed_payments_json','base','igv','total','gross_total','discount_total',
        'promotion_summary_json','loyalty_customer_code','loyalty_points_earned','loyalty_points_used',
        'rx_data','status','sunat_status','cdr','xml_path','pdf_path','greenter_mode',
        'dispatch_status','dispatch_method','dispatch_address','dispatch_tracking_code',
        'credit_note_total','debit_note_total','last_credit_note_code','last_debit_note_code',
        'sunat_void_status','sunat_void_reason','sunat_void_at','sunat_void_document_number','sunat_deadline_at',
        'cancelled_at','cancel_reason','prepared_at','dispatched_at','delivered_at','last_dispatch_event_at',
    ];
    protected $casts = [
        'correlative'=>'integer','base'=>'decimal:2','igv'=>'decimal:2','total'=>'decimal:2',
        'gross_total'=>'decimal:2','discount_total'=>'decimal:2',
        'credit_note_total'=>'decimal:2','debit_note_total'=>'decimal:2',
        'loyalty_points_earned'=>'integer','loyalty_points_used'=>'integer',
        'rx_data'=>'array','mixed_payments_json'=>'array','promotion_summary_json'=>'array',
        'cancelled_at'=>'datetime','prepared_at'=>'datetime','dispatched_at'=>'datetime',
        'delivered_at'=>'datetime','sunat_void_at'=>'datetime','sunat_deadline_at'=>'datetime',
    ];
    public function cashSession() { return $this->belongsTo(CashSession::class); }
    public function user() { return $this->belongsTo(User::class); }
    public function customer() { return $this->belongsTo(Customer::class); }
    public function documentSeries() { return $this->belongsTo(DocumentSeries::class); }
    public function items() { return $this->hasMany(SaleItem::class); }
    public function creditNotes() { return $this->hasMany(SaleCreditNote::class); }
    public function debitNotes() { return $this->hasMany(SaleDebitNote::class); }
    public function trackingEvents() { return $this->hasMany(SaleDispatchTrackingEvent::class); }
    public function promotionApplications() { return $this->hasMany(SalePromotionApplication::class); }
}
