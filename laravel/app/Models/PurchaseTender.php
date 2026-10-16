<?php
namespace App\Models;
class PurchaseTender extends BaseModel {
    protected $table = 'purchase_tenders';
    protected $fillable = ['company_id','code','title','status','closing_date','selected_provider_id','criteria_json','offers_json','notes'];
    protected $casts = ['closing_date'=>'date','criteria_json'=>'array','offers_json'=>'array'];
    public function selectedProvider() { return $this->belongsTo(Provider::class,'selected_provider_id'); }
    public function rfqs() { return $this->hasMany(PurchaseRfq::class,'tender_id'); }
}
