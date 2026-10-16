<?php
namespace App\Models;
class Provider extends BaseModel {
    protected $table = 'providers';
    protected $fillable = [
        'company_id','name','ruc','contact','contact_email','phone','address','fiscal_address',
        'commercial_contact','payment_terms','delivery_days','quality_score','on_time_rate',
        'credit_limit','default_currency','status','active','notes','ruc_validated_at',
    ];
    protected $casts = ['delivery_days'=>'integer','quality_score'=>'decimal:2','on_time_rate'=>'decimal:2','credit_limit'=>'decimal:2','active'=>'boolean','ruc_validated_at'=>'datetime'];
    public function products() { return $this->hasMany(Product::class); }
    public function purchaseOrders() { return $this->hasMany(PurchaseOrder::class); }
    public function supplierPriceLists() { return $this->hasMany(SupplierPriceList::class); }
    public function supplierBills() { return $this->hasMany(SupplierBill::class); }
}
