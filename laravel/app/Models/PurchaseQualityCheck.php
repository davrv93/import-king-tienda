<?php
namespace App\Models;
use Illuminate\Database\Eloquent\Model;
class PurchaseQualityCheck extends Model {
    protected $table = 'purchase_quality_checks';
    protected $fillable = ['receipt_id','product_id','lot','checklist_json','status','inspector','notes'];
    protected $casts = ['checklist_json'=>'array'];
    public function receipt() { return $this->belongsTo(PurchaseReceipt::class); }
    public function product() { return $this->belongsTo(Product::class); }
}
