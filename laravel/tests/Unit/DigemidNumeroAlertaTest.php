<?php

namespace Tests\Unit;

use App\Http\Controllers\Api\DigemidAlertController;
use PHPUnit\Framework\Attributes\DataProvider;
use PHPUnit\Framework\TestCase;

/**
 * La misma alerta llega escrita de formas distintas según de dónde venga.
 *
 * Desde el 19-09-2026 hay dos procedencias: la extensión del navegador manda
 * la ficha de digemid.minsa.gob.pe, y el servicio digemid-alerts-api manda la
 * de gob.pe, porque el portal veta por ASN a los proveedores de nube. Las dos
 * traen la misma alerta con otra URL, así que la deduplicación por URL de
 * detalle no las reconoce como la misma y se duplicaría.
 *
 * `alert_hash` tampoco sirve: se calcula con la URL del PDF, que también
 * difiere. Lo único estable es el NÚMERO, y por eso se compara por ahí.
 *
 * Los casos son literales de producción, no inventados.
 */
class DigemidNumeroAlertaTest extends TestCase
{
    public static function formatosReales(): array
    {
        return [
            // Portal central, y lo que manda la extensión.
            'titulo del portal'      => ['ALERTA DIGEMID Nº 109-2026', '109-2026'],
            'con grado masculino'    => ['ALERTA DIGEMID N° 42 - 2022', '42-2022'],
            'ruta de PDF del portal' => ['https://www.digemid.minsa.gob.pe/Archivos/Alertas/2026/ALERTA_108-26.pdf', '108-2026'],

            // gob.pe, que es por donde entra el servicio propio.
            'punto antes de la ordinal' => ['Alerta Digemid N.º 100 - 2026', '100-2026'],
            'con ceros a la izquierda'  => ['Alerta DIGEMID No 076 – 2026: Bromuro de rocuronio', '76-2026'],
            'slug de la ficha'          => ['/institucion/hjatch/informes-publicaciones/8612113-alerta-digemid-n-109-2026', '109-2026'],
            'PDF del CDN, año corto'    => ['https://cdn.www.gob.pe/uploads/document/file/10641979/8612113-alerta_109-26.pdf', '109-2026'],

            'sin número reconocible' => ['Comunicado de la Dirección', null],
            'vacío'                  => ['', null],
        ];
    }

    #[DataProvider('formatosReales')]
    public function test_reconoce_el_numero_venga_como_venga(?string $entrada, ?string $esperado): void
    {
        $this->assertSame(
            $esperado,
            DigemidAlertController::numeroDeAlerta($entrada),
            "No reconoció el número en «{$entrada}». Si un formato deja de "
            . 'reconocerse, esa alerta entra duplicada por la otra procedencia.'
        );
    }

    /**
     * «076» y «76» son la misma alerta.
     *
     * El portal escribe unas con ceros y otras sin ellos, y gob.pe cambia de
     * criterio entre instituciones. Sin normalizar, la misma alerta se
     * guardaría dos veces con dos códigos distintos.
     */
    public function test_los_ceros_a_la_izquierda_no_hacen_otra_alerta(): void
    {
        $this->assertSame(
            DigemidAlertController::numeroDeAlerta('ALERTA DIGEMID Nº 76-2026'),
            DigemidAlertController::numeroDeAlerta('Alerta Digemid N.º 076 - 2026')
        );
    }

    /** Un año de dos cifras es el mismo año. */
    public function test_el_anio_corto_y_el_largo_son_el_mismo(): void
    {
        $this->assertSame(
            DigemidAlertController::numeroDeAlerta('ALERTA DIGEMID Nº 109-2026'),
            DigemidAlertController::numeroDeAlerta('ALERTA_109-26.pdf')
        );
    }

    /** La comprobación tiene que seguir en el ingestor, no solo existir. */
    public function test_el_ingestor_comprueba_el_numero_antes_de_insertar(): void
    {
        $fuente = (string) file_get_contents(
            __DIR__ . '/../../app/Http/Controllers/Api/DigemidAlertController.php'
        );

        // Dos en `ingest()` —una barata antes de analizar el PDF y otra con el
        // número que salga del documento— y una en `sync()`, que es la ruta de
        // raspado directo. La declaración del método no cuenta.
        $llamadas = substr_count($fuente, '$this->yaExisteElNumero(');
        $this->assertGreaterThanOrEqual(
            3,
            $llamadas,
            "Solo quedan {$llamadas} comprobaciones por número. Cada ruta de "
            . 'entrada necesita la suya, o esa ruta vuelve a duplicar.'
        );

        $this->assertStringContainsString(
            "'DIGEMID-RETIRO'",
            $fuente,
            'La comprobación por número debe excluir los retiros: comparten tabla '
            . 'y su numeración es otra.'
        );
    }

    /**
     * Lo que va a una columna de texto tiene que ser texto.
     *
     * `analysis` lo produce un modelo de lenguaje leyendo el PDF, y cuando el
     * documento trae varios registros sanitarios ha devuelto un ARREGLO. Metido
     * tal cual en el insert, PostgreSQL responde «Array to string conversion» y
     * la alerta se pierde: el 19-09-2026 dos se quedaron fuera así, contadas
     * como «error» sin decir cuál.
     */
    public function test_un_arreglo_del_modelo_no_rompe_el_insert(): void
    {
        $m = new \ReflectionMethod(DigemidAlertController::class, 'comoTexto');

        $this->assertSame('EE-01234, EE-05678', $m->invoke(null, ['EE-01234', 'EE-05678']));
        $this->assertSame('EE-01234', $m->invoke(null, 'EE-01234'));
        $this->assertNull($m->invoke(null, null));
        $this->assertNull($m->invoke(null, []));
        $this->assertNull($m->invoke(null, '   '));
        // Anidado: se queda con lo que sea escalar en vez de reventar.
        $this->assertSame('EE-01234', $m->invoke(null, ['EE-01234', ['otro']]));
        // Y nunca desborda la columna.
        $this->assertSame(120, mb_strlen((string) $m->invoke(null, str_repeat('X', 400))));
    }
}
