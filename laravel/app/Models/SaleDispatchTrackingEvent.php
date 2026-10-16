<?php
namespace App\Models;
use Illuminate\Database\Eloquent\Model;
class SaleDispatchTrackingEvent extends Model {
    protected $table = 'sale_dispatch_tracking_events';
    protected $fillable = ['sale_id','sale_order_id','sale_delivery_id','code','title','status','carrier','tracking','location','responsible','receiver_name','receiver_document','notes','event_at','payload_json'];
    protected $casts = ['event_at'=>'datetime','payload_json'=>'array'];
    public function sale() { return $this->belongsTo(Sale::class); }
}
