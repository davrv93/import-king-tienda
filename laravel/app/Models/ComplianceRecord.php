<?php
namespace App\Models;
class ComplianceRecord extends BaseModel {
    protected $table = 'compliance_records';
    protected $fillable = ['company_id','template_id','template_code','template_title','date','area','responsible','supervisor','status','score','payload','notes'];
    protected $casts = ['date'=>'date','score'=>'integer','payload'=>'array'];
}
