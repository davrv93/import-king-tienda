<?php
namespace App\Models;
use Illuminate\Database\Eloquent\Model;
class CashReconciliation extends Model {
    protected $table = 'cash_reconciliations';
    protected $fillable = ['cash_session_id','method','expected_amount','counted_amount','difference','transaction_count','references_json'];
    protected $casts = ['expected_amount'=>'decimal:2','counted_amount'=>'decimal:2','difference'=>'decimal:2','transaction_count'=>'integer'];
    public function cashSession() { return $this->belongsTo(CashSession::class); }
}
