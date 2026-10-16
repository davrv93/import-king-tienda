<?php

namespace Tests\Unit;

use App\Support\Avisos\AlertaDigemidAviso;
use PHPUnit\Framework\TestCase;

/**
 * El aviso de alertas nuevas de DIGEMID.
 *
 * No se puede instanciar Laravel aquí, así que se comprueba el contrato y las
 * decisiones que evitan que el canal se vuelva ruido — que es el motivo por el
 * que su hermano `RetiroDigemidAviso` filtra por stock. Este no filtra, a
 * petición expresa, así que las salvaguardas son otras y tienen que seguir ahí.
 */
class AlertaDigemidAvisoTest extends TestCase
{
    private function fuente(): string
    {
        $ruta = __DIR__ . '/../../app/Support/Avisos/AlertaDigemidAviso.php';
        $this->assertFileExists($ruta);

        return (string) file_get_contents($ruta);
    }

    public function test_cumple_el_contrato_de_aviso(): void
    {
        $this->assertSame('alerta_digemid', AlertaDigemidAviso::clave());
        $this->assertSame('dueno', AlertaDigemidAviso::publico());
        $this->assertNotSame('', AlertaDigemidAviso::titulo());
        $this->assertNotSame('', AlertaDigemidAviso::descripcion());

        // 'evento' lo excluye el despachador: este aviso se evalúa por corte.
        $this->assertNotSame('evento', AlertaDigemidAviso::frecuencia());
        $this->assertContains(
            AlertaDigemidAviso::frecuencia(),
            ['diario', 'mediodia', 'cortes', 'continuo'],
            'Frecuencia desconocida: DespacharAvisos no la evaluaría nunca y el aviso no saldría.'
        );
    }

    public function test_esta_en_el_catalogo(): void
    {
        $catalogo = (string) file_get_contents(__DIR__ . '/../../app/Support/Avisos/Catalogo.php');
        $this->assertStringContainsString(
            'AlertaDigemidAviso::class',
            $catalogo,
            'Sin registrar en el catálogo, el aviso existe y no se despacha jamás.'
        );
    }

    /**
     * Un mensaje por corte, no uno por alerta.
     *
     * Al sincronizar entran decenas de golpe. Un mensaje por cada una sería una
     * ráfaga que nadie lee y que tarda minutos en salir por la cola.
     */
    public function test_agrupa_en_un_solo_mensaje(): void
    {
        $fuente = $this->fuente();
        $this->assertStringContainsString(
            'return [self::mensaje($destino, $nuevas)];',
            $fuente,
            'El aviso dejó de agrupar: si devuelve un mensaje por alerta, una ingesta '
            . 'normal dispara decenas de WhatsApp seguidos.'
        );
    }

    /** Solo lo publicado ESTE mes: una ingesta histórica trae años enteros. */
    public function test_se_limita_al_mes_en_curso(): void
    {
        $fuente = $this->fuente();
        $this->assertStringContainsString('startOfMonth()', $fuente);
        $this->assertStringContainsString('endOfMonth()', $fuente);
    }

    /** Solo lo recién entrado: si no, el mes se re-anuncia entero cada vez. */
    public function test_solo_avisa_de_lo_recien_entrado(): void
    {
        $fuente = $this->fuente();
        $this->assertMatchesRegularExpression(
            "/where\('created_at',\s*'>='/",
            $fuente,
            'Sin el filtro por fecha de entrada, cada alerta nueva vuelve a anunciar '
            . 'todas las del mes.'
        );
    }

    /** Los retiros tienen su propio aviso; mandar los dos es avisar dos veces. */
    public function test_no_pisa_al_aviso_de_retiros(): void
    {
        $this->assertStringContainsString("'DIGEMID-RETIRO'", $this->fuente());
    }

    /** Huella anti-repetición: el mismo grupo no se manda dos veces. */
    public function test_lleva_huella_para_no_repetirse(): void
    {
        $fuente = $this->fuente();
        $this->assertStringContainsString("'dedupe' => 'alerta_digemid:'", $fuente);
        $this->assertStringContainsString("'dedupe_horas'", $fuente);
    }
}
