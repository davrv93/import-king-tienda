<?php
namespace App\Models;
class AccountsPayable extends BaseModel {
    protected $table = 'accounts_payable';
    protected $fillable = ['company_id','supplier_bill_id','provider_id','document','amount','paid_amount','currency','due_date','status','notes'];
    protected $casts = ['amount'=>'decimal:2','paid_amount'=>'decimal:2','due_date'=>'date'];
    public function supplierBill() { return $this->belongsTo(SupplierBill::class); }
    public function provider() { return $this->belongsTo(Provider::class); }
}
