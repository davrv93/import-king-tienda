<?php
namespace App\Models;

/**
 * Patología — catálogo tenant-scoped, ligado al producto.
 * Mismo patrón que Category.
 */
class Patologia extends BaseModel {
    protected $table = 'patologias';
    protected $fillable = ['company_id','name','code','description'];
    public function products() { return $this->hasMany(Product::class, 'patologia_id'); }
}
