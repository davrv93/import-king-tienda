<?php
namespace App\Models;
class ReorderingRule extends BaseModel {
    protected $table = 'reordering_rules';
    protected $fillable = ['company_id','product_id','min_qty','max_qty','multiple_qty','preferred_provider_id','route','auto_rfq','active','last_run_at','notes'];
    protected $casts = ['min_qty'=>'decimal:2','max_qty'=>'decimal:2','multiple_qty'=>'decimal:2','active'=>'boolean','auto_rfq'=>'boolean','last_run_at'=>'datetime'];
    public function product() { return $this->belongsTo(Product::class); }
    public function preferredProvider() { return $this->belongsTo(Provider::class,'preferred_provider_id'); }
}
