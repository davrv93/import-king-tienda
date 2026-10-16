<?php
namespace App\Models;

/**
 * Alias de compatibilidad para modelos que resuelven User dentro de App\Models.
 * El modelo autenticable principal se mantiene en App\User para Laravel 8 legacy.
 */
class User extends \App\User {}
