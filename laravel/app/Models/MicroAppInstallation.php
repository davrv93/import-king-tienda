<?php

namespace App\Models;

/**
 * MicroAppInstallation — instalación de una microapp EN una empresa.
 *
 * Extiende BaseModel: hereda el TenantScope (filtra por company_id de forma
 * automática) y la inyección de company_id al crear. Así cada empresa solo ve
 * y gestiona SUS propias instalaciones, sin que ningún controller tenga que
 * acordarse de filtrar. Es el corazón del "cada compañía instala lo que necesita".
 */
class MicroAppInstallation extends BaseModel
{
    protected $table = 'core_app_installations';

    protected $fillable = [
        'company_id', 'app_id', 'app_slug', 'version', 'status',
        'settings', 'branches', 'installed_by',
        'installed_at', 'activated_at', 'paused_at', 'health',
    ];

    protected $casts = [
        'settings'     => 'array',
        'branches'     => 'array',
        'health'       => 'array',
        'installed_at' => 'datetime',
        'activated_at' => 'datetime',
        'paused_at'    => 'datetime',
    ];

    public function app()
    {
        return $this->belongsTo(MicroApp::class, 'app_id', 'id');
    }

    public function isActive(): bool
    {
        return $this->status === 'active';
    }
}
