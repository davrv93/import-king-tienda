<?php

namespace App\Domain\Inventario;

/** Regla de negocio del inventario por lotes que no se cumple. El controlador la devuelve como 422 (o 404). */
class LoteException extends \RuntimeException
{
    public function __construct(string $message, private int $status = 422)
    {
        parent::__construct($message);
    }

    public function status(): int
    {
        return $this->status;
    }
}
