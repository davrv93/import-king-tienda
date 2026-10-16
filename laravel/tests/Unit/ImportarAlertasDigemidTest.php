<?php

namespace Tests\Unit;

use PHPUnit\Framework\TestCase;

/**
 * El comando programado que pasa las alertas del servicio al catálogo.
 *
 * Cierra el último tramo que dependía de una persona: hasta el 19-09-2026 las
 * alertas solo entraban cuando alguien abría la pantalla y pulsaba
 * «Sincronizar». Se vigila que no vuelva a depender de una sesión de usuario.
 */
class ImportarAlertasDigemidTest extends TestCase
{
    private function fuente(): string
    {
        $ruta = __DIR__ . '/../../app/Console/Commands/ImportarAlertasDigemid.php';
        $this->assertFileExists($ruta);

        return (string) file_get_contents($ruta);
    }

    /**
     * No puede pasar por el endpoint HTTP.
     *
     * `/digemid-alerts/ingest` exige oauth + tenant + branch, y el planificador
     * no tiene sesión. Si alguien lo reescribe para llamar por HTTP, el comando
     * devolverá 401 en cada corrida y las alertas dejarán de entrar sin que
     * nadie se entere.
     */
    public function test_no_llama_al_endpoint_con_sesion(): void
    {
        // Sin comentarios: la cabecera del comando NOMBRA el endpoint para
        // explicar por qué NO lo usa, y comprobarlo sobre el fichero entero
        // haría fallar la prueba por la propia explicación.
        $fuente = preg_replace('#/\*.*?\*/#s', '', $this->fuente());
        $fuente = preg_replace('#^\s*//.*$#m', '', (string) $fuente);

        $this->assertStringNotContainsString(
            '/digemid-alerts/ingest',
            (string) $fuente,
            'El comando debe llamar a ingestarEntradas() directamente, no al endpoint: '
            . 'el planificador no tiene sesión de usuario.'
        );
        $this->assertStringContainsString('ingestarEntradas(', $fuente);
    }

    /** El pipeline reutilizado tiene que seguir siendo público. */
    public function test_el_pipeline_sigue_siendo_reutilizable(): void
    {
        $controlador = (string) file_get_contents(
            __DIR__ . '/../../app/Http/Controllers/Api/DigemidAlertController.php'
        );

        $this->assertStringContainsString(
            'public function ingestarEntradas(',
            $controlador,
            'Si vuelve a ser privado, el comando programado deja de compilar.'
        );
    }

    /** Sin servicio configurado no es un fallo: hay instancias que no lo tienen. */
    public function test_sin_configurar_no_falla(): void
    {
        $this->assertMatchesRegularExpression(
            '/if \(\$base === \x27\x27\)/',
            $this->fuente(),
            'Sin DIGEMID_API_URL el comando debe salir en silencio, no romper el planificador.'
        );
    }

    /** Lo más reciente primero: el id del servicio es orden de descarga, no fecha. */
    public function test_ordena_por_numero_de_alerta(): void
    {
        $this->assertStringContainsString(
            "usort(\$faltan",
            $this->fuente(),
            'Sin ordenar por año y número, las alertas nuevas quedan al final de la cola '
            . 'y el tope por corrida las deja fuera.'
        );
    }

    /** La clave del servicio no puede acabar en el navegador. */
    public function test_la_clave_se_lee_del_servidor(): void
    {
        $fuente = $this->fuente();
        $this->assertStringContainsString("config('services.digemid.key'", $fuente);
        $this->assertStringNotContainsString('VITE_', $fuente);
    }
}
