<?php
namespace App\Models;
class DocumentSeries extends BaseModel {
    protected $table = 'document_series';
    protected $fillable = ['company_id','company_ruc','company_name','terminal_code','document_type','sunat_code','series','next_number','padding','is_default','active','description','notes','last_issued_at','last_issued_number'];
    protected $casts = ['next_number'=>'integer','padding'=>'integer','is_default'=>'boolean','active'=>'boolean','last_issued_at'=>'datetime'];
}
