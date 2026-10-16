<?php

namespace App\Support;

use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * LimitePlan — los topes que impone el plan contratado de cada empresa.
 *
 * # POR QUÉ EXISTE ESTE ARCHIVO
 *
 * El tope de usuarios (`plans.max_users`) estaba escrito TRES veces, con la
 * misma consulta copiada y tres diferencias que nadie quiso:
 *
 *   · UserController::store            → NO descontaba las cuentas de soporte
 *   · CompanyUserController            → SÍ las descontaba (whereNotIn OCULTOS)
 *   · InnomaxOperacionController       → NO las descontaba
 *
 * O sea: en dos de los tres caminos, la propia cuenta de `pjgsoporte` ocupaba
 * un cupo del cliente, y un plan de 3 usuarios se sentía de 2. El comentario
 * del tercero decía, textualmente, «saltarse el límite que la pantalla oficial
 * sí respeta» — quien lo escribió ya sabía que había otro límite en otro sitio
 * y volvió a copiar la consulta en vez de reutilizarla. Esa es exactamente la
 * forma en que una regla de negocio se desincroniza sola.
 *
 * Ahora hay una sola. Y como es una sola, la excepción de soporte se escribe
 * una vez y vale para los tres caminos y para el cuarto que aparezca.
 *
 * # LA EXCEPCIÓN DE SOPORTE
 *
 * El dueño del negocio NO puede saltarse su propio tope: si su plan admite 3
 * usuarios, el cuarto se le rechaza igual que siempre. Quien sí puede es el
 * equipo de PJG (ver App\Support\Soporte), porque ampliar el cupo es un
 * servicio que se acuerda y se factura aparte, no algo que el cliente se
 * concede solo.
 */
class LimitePlan
{
    /**
     * ¿Se puede crear un usuario más en esta empresa?
     *
     * Devuelve NULL cuando sí (no hay tope, no se alcanzó, o quien pregunta
     * puede excederlo) y el mensaje de aviso cuando hay que bloquear. Se
     * devuelve string|null —y no una excepción— porque los tres llamadores ya
     * esperaban esa forma.
     *
     * @param bool $puedeExcederse  true = es soporte; se salta el tope.
     * @param bool $paraCliente     Cambia solo la redacción: la consola de
     *                              superadmin la lee el equipo de PJG («el
     *                              plan de esta compañía»), la pantalla de la
     *                              botica la lee el cliente («tu plan»).
     */
    public static function usuarios(int $companyId, bool $puedeExcederse = false, bool $paraCliente = true): ?string
    {
        if ($puedeExcederse) {
            return null;
        }
        if (! Schema::hasTable('companies') || ! Schema::hasTable('plans')) {
            return null;
        }

        $empresa = DB::table('companies')->where('id', $companyId)->first();
        if (! $empresa || empty($empresa->plan_id)) {
            return null;
        }

        $tope = DB::table('plans')->where('id', $empresa->plan_id)->value('max_users');
        if ($tope === null) {
            return null;
        }
        $tope = (int) $tope;

        // Las cuentas de soporte NO ocupan cupo del cliente: están en su tabla
        // de usuarios para poder asistirlo, no porque él las haya contratado.
        $actuales = \App\Models\User::where('company_id', $companyId)
            ->whereNotIn('email', Soporte::CUENTAS)
            ->count();

        if ($actuales < $tope) {
            return null;
        }

        return $paraCliente
            ? "Tu plan permite hasta {$tope} usuarios ({$actuales}/{$tope} en uso). Escríbenos para ampliarlo."
            : "El plan de esta compañía permite hasta {$tope} usuarios ({$actuales}/{$tope} en uso).";
    }
}
