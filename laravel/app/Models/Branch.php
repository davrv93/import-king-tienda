<?php

namespace App\Models;

/**
 * Branch — sucursal dentro de una empresa (multi-sucursal).
 *
 * Cada empresa puede tener N sucursales; cada una tiene su propio código
 * SUNAT de establecimiento (para GRE), dirección, e configuración de impresora.
 *
 * Extiende BaseModel → hereda TenantScope (filtra por company_id) e
 * inyección automática de company_id al crear.
 */
class Branch extends BaseModel
{
    protected $fillable = [
        'company_id', 'code', 'name', 'address', 'ubigeo', 'phone',
        'is_active', 'is_default', 'sunat_establecimiento', 'config_json',
    ];

    protected $casts = [
        'is_active'  => 'boolean',
        'is_default' => 'boolean',
        'config_json' => 'array',
    ];

    // ── Relaciones ─────────────────────────────────────────────────────────

    public function company()
    {
        return $this->belongsTo(Company::class);
    }

    public function sales()
    {
        return $this->hasMany(Sale::class, 'branch_id');
    }

    public function cashSessions()
    {
        return $this->hasMany(CashSession::class, 'branch_id');
    }

    // ── Scopes ─────────────────────────────────────────────────────────────

    public function scopeActivas($query)
    {
        return $query->where('is_active', true);
    }

    // ── Helpers ────────────────────────────────────────────────────────────

    public function isDefault(): bool
    {
        return (bool) $this->is_default;
    }
}
