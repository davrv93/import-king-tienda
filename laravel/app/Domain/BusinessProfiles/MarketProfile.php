<?php

namespace App\Domain\BusinessProfiles;

/**
 * Rubro minimarket/abarrotes — reutiliza el núcleo comercial completo
 * (POS, SUNAT, inventario con lotes/vencimiento para perecibles, compras,
 * caja, CRM, reportes) y desactiva la capa sanitaria-farmacéutica:
 * sin bloqueos DIGEMID, sin receta, sin RS/principio activo obligatorios.
 */
class MarketProfile extends BusinessProfile
{
    public function type(): string
    {
        return 'market';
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
        return 'CAJA-01';
    }

    public function assistantPersona(): array
    {
        return [
            'name'       => 'Kipu',
            'app'        => 'PjgFactMarket',
            'business'   => 'minimarket',
            'data_label' => 'TIENDA',
            'focus'      => 'ventas, stock, tendencias y reportería de la tienda',
        ];
    }

    public function defaultCategories(): array
    {
        return [
            'Abarrotes', 'Bebidas', 'Lácteos y huevos', 'Panadería',
            'Snacks y golosinas', 'Limpieza del hogar', 'Cuidado personal',
            'Congelados', 'Embutidos y fiambres', 'Frutas y verduras',
            'Mascotas', 'Licores',
        ];
    }
}
