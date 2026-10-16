<?php
namespace App\Models;
class DigemidAlert extends BaseModel {
    protected $table = 'digemid_alerts';
    protected $fillable = ['company_id','code','title','product','active','lot','affected_lot','affected_product_code','type','severity','status','source','published_at','url','pdf_url','pdf_text','pdf_base64','pdf_analysis_json','action','alert_hash'];
    protected $casts = ['published_at'=>'date'];
}
