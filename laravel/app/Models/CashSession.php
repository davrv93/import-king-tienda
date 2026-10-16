<?php
namespace App\Models;
class CashSession extends BaseModel {
    protected $table = 'cash_sessions';
    protected $fillable = [
        'company_id','code','terminal_code','store_code','user_id','opened_by_name','shift','currency',
        'opening_amount','expected_cash','expected_yape','expected_plin','expected_card','expected_transfer',
        'counted_cash','counted_yape','counted_plin','counted_card','counted_transfer','total_sales','difference',
        'denominations_json','closure_json','status','approval_status','approved_by','approved_at',
        'opened_at','closed_at','closed_by','closed_by_name','notes','ip_address','user_agent',
    ];
    protected $casts = [
        'opening_amount'=>'decimal:2','expected_cash'=>'decimal:2','expected_yape'=>'decimal:2',
        'expected_plin'=>'decimal:2','expected_card'=>'decimal:2','expected_transfer'=>'decimal:2',
        'counted_cash'=>'decimal:2','counted_yape'=>'decimal:2','counted_plin'=>'decimal:2',
        'counted_card'=>'decimal:2','counted_transfer'=>'decimal:2',
        'total_sales'=>'decimal:2','difference'=>'decimal:2',
        'opened_at'=>'datetime','closed_at'=>'datetime','approved_at'=>'datetime',
        'denominations_json'=>'array','closure_json'=>'array',
    ];
    public function user() { return $this->belongsTo(User::class); }
    public function sales() { return $this->hasMany(Sale::class); }
    public function movements() { return $this->hasMany(CashMovement::class); }
    public function reconciliations() { return $this->hasMany(CashReconciliation::class); }
    public function closureTicket() { return $this->hasOne(CashClosureTicket::class); }
}
