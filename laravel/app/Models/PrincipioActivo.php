<?php
namespace App\Models;

/**
 * Principio Activo — catálogo tenant-scoped, ligado al producto.
 * Mismo patrón que Category.
 */
class PrincipioActivo extends BaseModel {
    protected $table = 'principios_activos';
    protected $fillable = ['company_id','name','code','description'];
    public function products() { return $this->hasMany(Product::class, 'principio_activo_id'); }
}
