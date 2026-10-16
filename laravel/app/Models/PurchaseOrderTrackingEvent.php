<?php
namespace App\Models;
use Illuminate\Database\Eloquent\Model;
class PurchaseOrderTrackingEvent extends Model {
    protected $table = 'purchase_order_tracking_events';
    protected $fillable = ['purchase_order_id','code','title','status','location','responsible','notes','event_at','payload_json'];
    protected $casts = ['event_at'=>'datetime','payload_json'=>'array'];
    public function purchaseOrder() { return $this->belongsTo(PurchaseOrder::class); }
}
