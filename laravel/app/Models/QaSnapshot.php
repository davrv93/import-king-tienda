<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;

/**
 * Una corrida de la matriz de pruebas. Global: describe el código, no a una
 * empresa. Ver database/migrations/2026_09_16_000100_create_qa_snapshots_table.php.
 */
class QaSnapshot extends Model
{
    protected $table = 'qa_snapshots';

    protected $fillable = ['generado', 'motor', 'base', 'host', 'resumen', 'payload'];

    protected $casts = [
        'generado' => 'datetime',
        'resumen'  => 'array',
        'payload'  => 'array',
    ];
}
