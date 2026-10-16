<?php
namespace App\Models;

use Illuminate\Database\Eloquent\Model;

// Catalogo global DIGEMID (sin TenantScope). PK = codigo (Cod_Prod DIGEMID),
// cruza con products.digemid_code.
class DigemidProducto extends Model {
    protected $table = 'digemid_productos';
    protected $primaryKey = 'codigo';
    public $incrementing = false;
    protected $fillable = [
        'codigo','nombre_comercial','concentracion','concentracion_valor',
        'concentracion_unidad','forma_farmaceutica','presentacion','fraccion',
        'registro_sanitario','titular','fabricante','ifa_raw','rubro',
        'es_generico','situacion','fecha_actualizacion_fuente',
    ];
    protected $casts = [
        'es_generico' => 'boolean',
        'concentracion_valor' => 'decimal:4',
        'fraccion' => 'decimal:2',
    ];

    public function principiosActivos() {
        return $this->belongsToMany(
            DigemidPrincipioActivo::class,
            'digemid_producto_principio_activo',
            'producto_codigo',
            'principio_activo_id'
        );
    }

    public function productoLocal() {
        return $this->hasOne(Product::class, 'digemid_code', 'codigo');
    }

    /**
     * Equivalentes: mismo conjunto EXACTO de principios activos, misma
     * concentracion y misma forma farmaceutica (criterio DCI+concent+forma).
     */
    public function equivalentes() {
        $ids = $this->principiosActivos()->pluck('digemid_principios_activos.id')->sort()->values();
        if ($ids->isEmpty()) {
            return DigemidProducto::query()->whereRaw('1=0');
        }
        return DigemidProducto::query()
            ->where('codigo', '!=', $this->codigo)
            ->where('concentracion', $this->concentracion)
            ->where('forma_farmaceutica', $this->forma_farmaceutica)
            ->whereHas('principiosActivos', function ($q) use ($ids) {
                $q->whereIn('digemid_principios_activos.id', $ids);
            }, '=', $ids->count())
            ->whereDoesntHave('principiosActivos', function ($q) use ($ids) {
                $q->whereNotIn('digemid_principios_activos.id', $ids);
            })
            ->orderByDesc('es_generico');
    }
}
