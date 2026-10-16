<?php
namespace App\Models;
class SupplierBill extends BaseModel {
    protected $table = 'supplier_bills';
    protected $fillable = ['company_id','purchase_order_id','invoice','supplier_ruc','serie','correlativo','issue_date','due_date','currency','subtotal','igv','total','perception','retention','billing_policy','match_status','status','payment_status','paid_at','tax_details_json','matching_json','notes'];
    protected $casts = ['subtotal'=>'decimal:2','igv'=>'decimal:2','total'=>'decimal:2','perception'=>'decimal:2','retention'=>'decimal:2','issue_date'=>'date','due_date'=>'date','paid_at'=>'datetime','tax_details_json'=>'array','matching_json'=>'array'];
    public function purchaseOrder() { return $this->belongsTo(PurchaseOrder::class); }
    public function accountsPayable() { return $this->hasMany(AccountsPayable::class,'supplier_bill_id'); }
}
