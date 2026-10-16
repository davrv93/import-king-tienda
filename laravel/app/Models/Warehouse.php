<?php
namespace App\Models;
class Warehouse extends BaseModel {
    protected $table = 'warehouses';
    protected $fillable = ['company_id','code','name','type','address','phone','responsible','is_default','status','notes'];
    protected $casts = ['is_default'=>'boolean'];
    public function locations() { return $this->hasMany(WarehouseLocation::class); }
    public function lots() { return $this->hasMany(ProductLot::class); }
}
