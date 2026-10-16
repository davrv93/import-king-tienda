<?php

namespace App\Support;

/**
 * Soporte — quién es «el equipo de PJG» dentro de una instancia de cliente.
 *
 * # POR QUÉ EXISTE ESTE ARCHIVO
 *
 * La lista de cuentas de soporte estaba escrita TRES veces, con tres formas
 * distintas y sin ninguna relación entre ellas:
 *
 *   · CompanyUserController::OCULTOS  → las tres cuentas, para no mostrarlas
 *                                       en la tabla de usuarios del cliente.
 *   · AuthController                  → solo 'pjgsoporte', comparando el
 *                                       correo a mano, para avisar por
 *                                       WhatsApp cuando soporte entra.
 *   · frontend/src/core/PlanGate.jsx  → las tres otra vez, en JavaScript.
 *
 * Tres listas que hay que acordarse de actualizar a la vez. Este archivo es la
 * única del backend; el espejo de JavaScript vive en PlanGate.jsx y debe
 * coincidir (son dos lenguajes, no hay forma de compartirla).
 *
 * # QUÉ NO ES
 *
 * NO es un rol. `pjgsoporte` ya tiene `role = 'admin'` en la base, y
 * `admin` ya puede ver y hacer todo lo que un rol puede conceder — eso
 * funciona desde siempre y no hace falta tocarlo.
 *
 * Esto responde una pregunta DISTINTA, que ningún rol puede contestar: el
 * admin del cliente TAMBIÉN es `role = 'admin'`, así que para las decisiones
 * que separan «nuestro admin» de «el suyo» —instalar una app de pago, crear
 * un usuario por encima del tope del plan— hay que mirar la identidad, no el
 * rol. Eso es lo único que hace esta clase.
 */
class Soporte
{
    /**
     * Cuentas del equipo. Se comparan en minúsculas y sin espacios.
     *
     * Espejo exacto de CUENTAS_SOPORTE en frontend/src/core/PlanGate.jsx:
     * si se toca una, hay que tocar la otra.
     */
    public const CUENTAS = ['pjgsoporte', 'davrv93@gmail.com', 'davrv93'];

    /**
     * ¿Esta petición la hace el equipo de PJG?
     *
     * Acepta cualquier objeto con `->email` (App\User, un stdClass de una
     * consulta suelta, o null) para poder llamarse desde cualquier sitio sin
     * exigir un modelo concreto.
     */
    public static function esCuenta($usuario): bool
    {
        $correo = strtolower(trim((string) ($usuario->email ?? '')));

        return $correo !== '' && in_array($correo, self::CUENTAS, true);
    }
}
