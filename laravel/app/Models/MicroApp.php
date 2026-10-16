<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;

/**
 * MicroApp — una aplicación del catálogo GLOBAL del MicroHub (core_apps).
 *
 * NO extiende BaseModel a propósito: el catálogo es la "tienda" y es idéntico
 * para todas las empresas, así que no lleva company_id ni TenantScope. La
 * relación con el tenant vive en MicroAppInstallation.
 */
class MicroApp extends Model
{
    protected $table = 'core_apps';

    protected $fillable = [
        'slug', 'name', 'version', 'category', 'icon', 'color',
        'short_description', 'description', 'publisher',
        'dependencies', 'permissions', 'manifest',
        'min_core_version', 'is_core', 'is_featured', 'is_implemented',
        'status', 'sort_order',
    ];

    protected $casts = [
        'dependencies'   => 'array',
        'permissions'    => 'array',
        'manifest'       => 'array',
        'is_core'        => 'boolean',
        'is_featured'    => 'boolean',
        'is_implemented' => 'boolean',
        'sort_order'     => 'integer',
    ];

    public function installations()
    {
        return $this->hasMany(MicroAppInstallation::class, 'app_id', 'id');
    }
}
