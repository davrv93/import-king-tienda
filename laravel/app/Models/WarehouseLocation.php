<?php
namespace App\Models;
class WarehouseLocation extends BaseModel {
    protected $table = 'warehouse_locations';
    protected $fillable = ['warehouse_id','parent_id','code','name','zone','type','cold_chain','temperature_min','temperature_max','usage','is_virtual','allow_sales','allow_receipts','sort_order','status','notes'];
    protected $casts = ['cold_chain'=>'boolean','temperature_min'=>'decimal:2','temperature_max'=>'decimal:2','is_virtual'=>'boolean','allow_sales'=>'boolean','allow_receipts'=>'boolean','sort_order'=>'integer'];
    public function warehouse() { return $this->belongsTo(Warehouse::class); }
    public function parent() { return $this->belongsTo(WarehouseLocation::class,'parent_id'); }
    public function children() { return $this->hasMany(WarehouseLocation::class,'parent_id'); }
    public function lots() { return $this->hasMany(ProductLot::class,'location_id'); }
}
