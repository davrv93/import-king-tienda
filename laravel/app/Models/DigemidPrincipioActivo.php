<?php
namespace App\Models;

use Illuminate\Database\Eloquent\Model;

// Catalogo global DIGEMID (sin TenantScope): principios activos / DCI.
class DigemidPrincipioActivo extends Model {
    protected $table = 'digemid_principios_activos';
    protected $fillable = ['nombre_dci'];

    public function productos() {
        return $this->belongsToMany(
            DigemidProducto::class,
            'digemid_producto_principio_activo',
            'principio_activo_id',
            'producto_codigo'
        );
    }
}
