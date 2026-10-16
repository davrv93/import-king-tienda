<?php

namespace App\Models;

use App\Models\Scopes\TenantScope;
use Illuminate\Database\Eloquent\Model;

/**
 * BaseModel — Aplica TenantScope automáticamente en todos los modelos operativos.
 * Los modelos sin multitenancy (Plan, DiagnosticCondition, etc.) extienden Model directamente.
 */
abstract class BaseModel extends Model
{
    protected static function booted(): void
    {
        static::addGlobalScope(new TenantScope());

        // Inyectar company_id automáticamente al crear registros
        static::creating(function (self $model) {
            if (
                app()->has('tenant')
                && empty($model->company_id)
                && in_array('company_id', $model->getFillable(), true)
            ) {
                $model->company_id = app('tenant')->id;
            }
        });
    }
}
