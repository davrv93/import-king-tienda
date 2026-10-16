<?php
namespace App\Models;
use Illuminate\Database\Eloquent\Model;
class SunatSendLog extends Model {
    protected $table = 'sunat_send_logs';
    protected $fillable = ['source','document_id','document_number','document_type','mode','status','message','missing_json','payload_json','response_json'];
    protected $casts = ['missing_json'=>'array','payload_json'=>'array','response_json'=>'array'];
}
