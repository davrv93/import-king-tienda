<?php

namespace Database\Seeders;

use Illuminate\Database\Seeder;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Facades\Schema;

/**
 * QaDemoSeeder — deja lista una empresa ficticia para la plataforma de pruebas
 * (QA Hub): botica `botica-qa`, con un usuario administrador que ve todas las
 * opciones (el rol 'admin' es ['*'] en el contrato de permisos, así que no hace
 * falta sembrar permisos).
 *
 * NO se llama desde DatabaseSeeder a propósito: no debe nacer en producción por
 * un `db:seed` cualquiera. Se corre a mano en la instancia de pruebas/local:
 *
 *     php artisan db:seed --class="Database\Seeders\QaDemoSeeder" --force
 *
 * IDEMPOTENTE: busca por slug/email y no duplica.
 *
 * ⚠ LO QUE ESTE SEEDER HIZO EN PRODUCCIÓN EL 17-09-2026, Y POR QUÉ AHORA SE
 * DEFIENDE SOLO.
 *
 * El usuario de pruebas se sembraba con
 * `updateOrInsert(['email' => 'davrv93'], …)`. En boticalima2 existía un
 * administrador REAL cuyo correo era, literalmente, la cadena `davrv93` — no
 * una dirección. La coincidencia fue exacta, así que el seeder no creó nada:
 * SOBREESCRIBIÓ esa cuenta. Le cambió el nombre a «David QA», la movió a la
 * empresa de pruebas y le puso la contraseña literal que hay unas líneas más
 * abajo. Era una cuenta viva, con 60 tokens y 13 ventas emitidas.
 *
 * El dueño del sistema lo vio así: al entrar, la aplicación decía «Botica QA» y
 * le preguntaba a qué sucursal ingresaba.
 *
 * Dos cambios para que no se repita:
 *   1. El correo de pruebas va en un dominio de pruebas. Una cadena suelta como
 *      `davrv93` puede ser el correo de cualquiera; `davrv93@qa.pjgfactsalud.test`
 *      no lo es de nadie.
 *   2. Antes de tocar un usuario se comprueba de QUIÉN es. Si la fila que
 *      coincide pertenece a otra empresa, el seeder se PARA y lo dice, en vez
 *      de adoptarla.
 *   3. Y no corre en una instancia que no sea de pruebas: exige el mismo
 *      interruptor que el resto del QA Hub (`QA_RUNNER_ENABLED`).
 */
class QaDemoSeeder extends Seeder
{
    private const SLUG = 'botica-qa';
    private const ADMIN_EMAIL = 'admin@qa.local';
    private const ADMIN_PASS = 'PjgFact2026*';
    /** Dominio reservado: ningún correo real puede caer aquí. */
    private const EQUIPO_EMAIL = 'davrv93@qa.pjgfactsalud.test';

    public function run()
    {
        if (! Schema::hasTable('companies') || ! Schema::hasTable('users')) {
            return;
        }

        $now = now();

        $companyId = DB::table('companies')->where('slug', self::SLUG)->value('id');

        // LA PUERTA ESTÁ EN CREAR, NO EN ACTUALIZAR.
        //
        // La primera versión exigía QA_RUNNER_ENABLED siempre, y rompió la
        // matriz de boticalima2 —que es donde corre— sin que nadie lo notara:
        // el seeder no sembraba, `db:seed` devolvía éxito y las pruebas
        // corrían contra una empresa QA vacía.
        //
        // La distinción que importa es otra: que la empresa de pruebas NAZCA
        // en una instancia de cliente es lo que nadie quiere, y es lo que pasó
        // el 17-09-2026. Que se ponga al día donde YA existe es el trabajo
        // normal de la matriz. Así que se exige el interruptor solo para
        // crearla, y se LANZA en vez de callar: quien llame tiene que
        // enterarse.
        if (! $companyId && ! config('qa.runner_enabled')) {
            throw new \RuntimeException(
                'QaDemoSeeder: la empresa ' . self::SLUG . ' no existe en esta instancia y QA_RUNNER_ENABLED '
                . 'está apagado. Crear una empresa de pruebas en una instancia de cliente no se hace por '
                . 'descuido: enciende el interruptor a conciencia o siembra en la instancia de pruebas.'
            );
        }

        if (! $companyId) {
            $companyId = DB::table('companies')->insertGetId([
                'slug'             => self::SLUG,
                'nombre_comercial' => 'Botica QA',
                'razon_social'     => 'BOTICA QA DEMO S.A.C.',
                'ruc'              => '20999999999',
                'email'            => 'qa@pjgfactsalud.test',
                'telefono'         => '01-000-0000',
                'direccion'        => 'Av. de Pruebas 123',
                'ubigeo'           => '150101',
                'distrito'         => 'LIMA',
                'provincia'        => 'LIMA',
                'departamento'     => 'LIMA',
                'business_type'    => 'farmacia',
                'accent_color'     => '#0f6e56',
                'plan_id'          => 'ejecutivo',
                'plan_starts_at'   => $now->toDateString(),
                'sunat_mode'       => 'beta',
                'serie_boleta'     => 'B001',
                'serie_factura'    => 'F001',
                'serie_nota_venta' => 'NV01',
                'serie_nc'         => 'BC01',
                'serie_nd'         => 'BD01',
                'serie_guia_remision' => 'T001',
                'is_active'        => true,
                'created_at'       => $now,
                'updated_at'       => $now,
            ]);
        }

        \App\Services\CompanyProvisioningService::provision($companyId);

        DB::table('users')->updateOrInsert(
            ['email' => self::ADMIN_EMAIL],
            [
                'name'       => 'Administrador QA',
                'password'   => Hash::make(self::ADMIN_PASS),
                'role'       => 'admin',
                'company_id' => $companyId,
                'is_active'  => true,
                'created_at' => $now,
                'updated_at' => $now,
            ]
        );

        // Usuario personal del equipo (pedido): mismo rol admin, misma empresa.
        //
        // Antes de escribir se mira de quién es la fila. Si existe y es de OTRA
        // empresa, es una cuenta real que coincidió por casualidad: el seeder se
        // para. Adoptarla es lo que rompió boticalima2 (ver la cabecera).
        $ajeno = DB::table('users')
            ->where('email', self::EQUIPO_EMAIL)
            ->where('company_id', '<>', $companyId)
            ->first(['id', 'name', 'company_id']);
        if ($ajeno) {
            $this->command->error(
                "QaDemoSeeder: el correo " . self::EQUIPO_EMAIL . " ya es del usuario {$ajeno->id} "
                . "(«{$ajeno->name}», empresa {$ajeno->company_id}). NO se toca. Revisa a mano."
            );

            return;
        }

        DB::table('users')->updateOrInsert(
            ['email' => self::EQUIPO_EMAIL],
            [
                'name'       => 'David QA',
                'password'   => Hash::make('Davrv123'),
                'role'       => 'admin',
                'company_id' => $companyId,
                'is_active'  => true,
                'created_at' => $now,
                'updated_at' => $now,
            ]
        );

        $this->instalarApps($companyId, $now);

        $this->command->info("QA demo lista · company_id={$companyId} · " . self::ADMIN_EMAIL . ' · ' . self::EQUIPO_EMAIL);
    }

    /**
     * Instala en la empresa de pruebas las apps del MicroHub que los specs dan
     * por supuestas.
     *
     * POR QUÉ HACE FALTA. Varias funciones viven detrás de una app y son
     * FAIL-CLOSED: sin instalar, el backend no devuelve un error, devuelve
     * vacío. `branchesDeLaEmpresa()` contesta `[]` y el precio por unidad no se
     * calcula. Para un spec eso no se distingue de un fallo de verdad, y ese es
     * justo el modo de fallo caro: la pantalla sale en blanco, la prueba dice
     * «no aparece la sucursal» y se persigue el bug en la vista.
     *
     * El 18-09-2026 botica-qa no tenía NINGUNA app instalada y los tres casos de
     * `sucursales` fallaban por esto, no por lo que decían estar probando.
     *
     * SOLO TOCA LA EMPRESA DE PRUEBAS. Instalar apps en una empresa de cliente
     * es cambiarle lo que ve y —según el plan— lo que paga; este método recibe
     * el id de botica-qa y no mira ningún otro.
     */
    private function instalarApps(int $companyId, $now): void
    {
        // Cada una está aquí porque un spec la necesita. Si se añade una,
        // que sea por el mismo motivo y con el spec que lo pide.
        $apps = [
            'sucursales',            // e2e/sucursales.spec.mjs — traspasos y stock por sucursal
            'lotes-precio-unitario', // e2e/catalogo y pos — precio/costo por presentación
        ];

        foreach ($apps as $slug) {
            $app = DB::table('core_apps')->where('slug', $slug)->first();
            if (!$app) {
                // El catálogo global es de cada instancia. Si la app no está
                // dada de alta aquí, se dice y se sigue: es mejor que un spec
                // falle con su propio mensaje a que el seeder reviente entero.
                $this->command->warn("QA: la app '{$slug}' no existe en core_apps de esta instancia; el spec que la use fallará.");
                continue;
            }

            DB::table('core_app_installations')->updateOrInsert(
                ['company_id' => $companyId, 'app_slug' => $slug],
                [
                    'app_id'       => $app->id,
                    'version'      => $app->version ?? '1.0.0',
                    'status'       => 'active',
                    'installed_at' => $now,
                    'activated_at' => $now,
                    'paused_at'    => null,
                    'created_at'   => $now,
                    'updated_at'   => $now,
                ]
            );
        }
    }
}
