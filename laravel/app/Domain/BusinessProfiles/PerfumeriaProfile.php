<?php

namespace App\Domain\BusinessProfiles;

/**
 * Rubro perfumería (Import King) — núcleo comercial completo (POS con nota de
 * venta, boleta y factura, caja, pedidos web, compras, reportes) sin la capa
 * sanitaria: sin bloqueos DIGEMID, sin receta, sin registro sanitario ni
 * principio activo obligatorios.
 */
class PerfumeriaProfile extends BusinessProfile
{
    public function type(): string
    {
        return 'perfumeria';
    }

    public function blocksDigemidSales(): bool
    {
        return false;
    }

    /** Los perfumes no vencen: sale primero lo que entró primero (PEPS por lote de ingreso). */
    public function ordenSalidaLotes(): string
    {
        return 'peps';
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
            'name'       => 'Aura',
            'app'        => 'Perfumería',
            'business'   => 'perfumería',
            'data_label' => 'TIENDA',
            'focus'      => 'ventas, pedidos web, stock y perfumes más vendidos',
        ];
    }

    public function defaultCategories(): array
    {
        return [
            'Para ella', 'Para él', 'Unisex', 'Árabes', 'Nicho',
            'Sets y estuches', 'Body splash', 'Cremas y cuidado',
        ];
    }
}
