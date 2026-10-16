<?php

namespace App\Domain\BusinessProfiles;

/**
 * Rubro farmacia/botica — comportamiento histórico del sistema, sin cambios:
 * bloqueos DIGEMID en POS/FEFO, receta médica, RS/principio activo
 * obligatorios en el catálogo.
 */
class FarmaciaProfile extends BusinessProfile
{
    public function type(): string
    {
        return 'farmacia';
    }

    public function blocksDigemidSales(): bool
    {
        return true;
    }

    public function supportsPrescriptions(): bool
    {
        return true;
    }

    public function requiresSanitaryFields(): bool
    {
        return true;
    }

    public function defaultTerminal(): string
    {
        return 'BOTICA-01';
    }

    public function assistantPersona(): array
    {
        return [
            'name'       => 'Eule',
            'app'        => 'PJG Farma',
            'business'   => 'botica',
            'data_label' => 'FARMACIA',
            'focus'      => 'la operación de la botica',
        ];
    }

    public function defaultCategories(): array
    {
        return [
            'Analgésicos', 'Antiinflamatorios', 'Antibióticos', 'Digestivos',
            'Electrolitos', 'Antialérgicos', 'Dermatológicos', 'Diabetes',
        ];
    }
}
