<?php
namespace App\Models;
class ProductLot extends BaseModel {
    protected $table = 'product_lots';
    protected $fillable = [
        'company_id','product_id','lot','lot_number','batch_code','manufacturing_date','expiry','expiry_date',
        'stock','qty','qty_available','qty_reserved','blocked_qty','min_stock','cost','price','location',
        'warehouse_id','location_id','status','quality_status','digemid_alert','alert_code',
        'storage_condition','temperature_min','temperature_max','quarantine_reason','last_counted_at',
        'purchase_order_id','notes',
    ];
    protected $casts = [
        'manufacturing_date'=>'date','expiry'=>'date','expiry_date'=>'date',
        'stock'=>'integer','qty'=>'integer','qty_available'=>'integer','qty_reserved'=>'integer','blocked_qty'=>'integer','min_stock'=>'integer',
        'cost'=>'decimal:2','price'=>'decimal:2','temperature_min'=>'decimal:2','temperature_max'=>'decimal:2',
        'digemid_alert'=>'boolean','last_counted_at'=>'datetime',
    ];
    public function product() { return $this->belongsTo(Product::class); }
    public function warehouse() { return $this->belongsTo(Warehouse::class); }
    public function warehouseLocation() { return $this->belongsTo(WarehouseLocation::class,'location_id'); }
}
