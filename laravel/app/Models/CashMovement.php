<?php
namespace App\Models;
class CashMovement extends BaseModel {
    protected $table = 'cash_movements';
    protected $fillable = ['company_id','cash_session_id','code','type','method','amount','reason','reference','user_id','user_name','approval_status','approved_by','approved_at','payload_json'];
    protected $casts = ['amount'=>'decimal:2','approved_at'=>'datetime'];
    public function cashSession() { return $this->belongsTo(CashSession::class); }
    public function user() { return $this->belongsTo(User::class); }
}
