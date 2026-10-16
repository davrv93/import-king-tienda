<?php
namespace App\Models;
class CashClosureTicket extends BaseModel {
    protected $table = 'cash_closure_tickets';
    protected $fillable = ['company_id','cash_session_id','ticket_number','payload_hash','status','payload_json','ticket_html','generated_by','generated_by_name','generated_at'];
    protected $casts = ['generated_at'=>'datetime'];
    public function cashSession() { return $this->belongsTo(CashSession::class); }
    public function generatedBy() { return $this->belongsTo(User::class,'generated_by'); }
}
