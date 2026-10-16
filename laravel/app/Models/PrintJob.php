<?php
namespace App\Models;
use Illuminate\Database\Eloquent\Model;
class PrintJob extends Model {
    protected $table = 'print_jobs';
    protected $fillable = ['sale_id','document_number','document_type','printer_method','status','error_message','user_id','terminal_code'];
    public function sale() { return $this->belongsTo(Sale::class); }
}
