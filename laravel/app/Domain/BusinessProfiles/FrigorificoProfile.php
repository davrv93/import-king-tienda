<?php

namespace App\Domain\BusinessProfiles;

/**
 * Rubro frigorífico / carnes, aves y pescados — reutiliza el núcleo comercial
 * (POS, SUNAT, inventario con lotes/vencimiento para perecibles, cadena de
 * frío, compras con control de temperatura, caja, CRM, reportes) y desactiva
 * la capa sanitaria-farmacéutica: sin bloqueos DIGEMID, sin receta, sin RS.
 *
 * El control sanitario aquí es SENASA / SANIPES / DIGESA (trazabilidad de
 * lote, origen y cadena de frío), que se apoya en la infraestructura de lotes.
 */
class FrigorificoProfile extends BusinessProfile
{
    public function type(): string
    {
        return 'frigorifico';
    }

    public function blocksDigemidSales(): bool
    {
        return false;
    }

    public function supportsPrescriptions(): bool
    {
        return false;
    }

    public function requiresSanitaryFields(): bool
    {
        return false;
    }

    public function defaultTerminal(): string
    {
        return 'FRIGO-01';
    }

    public function assistantPersona(): array
    {
        return [
            'name'       => 'Charqui',
            'app'        => 'PjgFactFrío',
            'business'   => 'frigorífico',
            'data_label' => 'FRIGORÍFICO',
            'focus'      => 'ventas de carnes por kilo, cadena de frío, lotes, vencimientos y trazabilidad sanitaria',
        ];
    }

    public function defaultCategories(): array
    {
        return [
            'Carnes rojas', 'Aves', 'Pescados y mariscos', 'Embutidos y fiambres',
            'Congelados', 'Menudencias', 'Procesados cárnicos', 'Hielo e insumos',
        ];
    }
}
