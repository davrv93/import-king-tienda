<?php

namespace App\Models;

class Customer extends BaseModel
{
    protected $table = 'customers';

    protected $fillable = [
        'company_id',
        'document_type',
        'customer_document',
        'customer_name',
        'email',
        'phone',
        'address',
        'notes',
        'source',
        'import_profile',
        'status',
        'last_sale_id',
        'last_sale_at',
        'sales_count',
        'total_spent',
    ];

    protected $casts = [
        'last_sale_at' => 'datetime',
        'sales_count' => 'integer',
        'total_spent' => 'decimal:2',
    ];

    public function sales()
    {
        return $this->hasMany(Sale::class, 'customer_id');
    }
}
