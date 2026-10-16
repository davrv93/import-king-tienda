<?php

namespace App\Models\Scopes;

use Illuminate\Database\Eloquent\Builder;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Scope;

class TenantScope implements Scope
{
    public function apply(Builder $builder, Model $model): void
    {
        // Si no hay tenant resuelto (CLI, migrations, seeders), no filtrar
        if (! app()->has('tenant')) {
            return;
        }

        $tenant = app('tenant');
        if ($tenant && isset($tenant->id)) {
            $builder->where($model->getTable() . '.company_id', $tenant->id);
        }
    }
}
