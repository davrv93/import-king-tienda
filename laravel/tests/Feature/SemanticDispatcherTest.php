<?php

namespace Tests\Feature;

use App\Http\Controllers\Api\SemanticSearchController;
use App\Services\SemanticDispatcher;
use Tests\TestCase;

final class SemanticDispatcherTest extends TestCase
{
    /**
     * Cuántas consultas tiene el corpus semántico AHORA.
     *
     * Antes esto era el literal `1000` y la prueba empezó a fallar el día que
     * alguien añadió consultas al JSON (`stats.queries` = 1123): el número
     * mágico medía el tamaño del archivo, no el contrato. Se lee del propio
     * archivo y se exige además un mínimo, para que un JSON truncado no pase.
     */
    private function corpusQueries(): int
    {
        $data = json_decode(file_get_contents(database_path('data/semanticDispatcherData.json')), true);
        $total = count($data['queries'] ?? []);
        $this->assertGreaterThanOrEqual(1000, $total, 'el corpus semántico se encogió: revisar semanticDispatcherData.json');
        return $total;
    }

    public function test_dispatcher_returns_product_route_and_diagnosis(): void
    {
        $dispatcher = new SemanticDispatcher(database_path('data/semanticDispatcherData.json'));
        $response = $dispatcher->dispatch('PARACETAMOL500MG!!!', 'all', 5);

        $this->assertSame($this->corpusQueries(), $response['stats']['queries']);
        $this->assertNotEmpty($response['results']);
        $this->assertSame('inventory', $response['route']);
        $this->assertSame('stock_producto', $response['intent']);
        $this->assertTrue($response['diagnosis']['flags']['specialCharsIgnored']);
        $this->assertTrue($response['diagnosis']['flags']['attachedUnitsDetected']);
    }

    public function test_dispatcher_normalizes_no_spaces_synonyms_and_special_chars(): void
    {
        $dispatcher = new SemanticDispatcher(database_path('data/semanticDispatcherData.json'));
        $response = $dispatcher->dispatch('meardealorinar', 'all', 5);

        $this->assertSame('consulta_sintoma', $response['intent']);
        $this->assertTrue($response['diagnosis']['flags']['noSpacesSegmented']);
        $this->assertNotEmpty($response['diagnosis']['synonymsMatched']);
    }

    /**
     * La ruta es PRIVADA a propósito.
     *
     * `routes/api.php` la declara dentro del grupo `oauth`+`tenant`, así que
     * sin token la respuesta correcta es 401. La prueba decía `assertOk()`
     * llamando sin credenciales: eso jamás podía pasar. Se fija primero el
     * contrato real de la ruta y después, con el controlador en la mano, la
     * forma del JSON del motor semántico.
     */
    public function test_api_search_endpoint_exige_sesion(): void
    {
        $this->getJson('/api/semantic-dispatcher/search?q=ClonaZepam05%20SINRECETA')
            ->assertStatus(401);
    }

    public function test_api_search_endpoint_devuelve_el_contrato_del_motor(): void
    {
        $request = \Illuminate\Http\Request::create(
            '/api/semantic-dispatcher/search',
            'GET',
            ['q' => 'ClonaZepam05 SINRECETA']
        );

        $response = app(SemanticSearchController::class)($request, app(SemanticDispatcher::class));
        $json = json_decode($response->getContent(), true);

        $this->assertSame(200, $response->getStatusCode());
        $this->assertSame($this->corpusQueries(), $json['stats']['queries']);
        $this->assertSame('receta_producto', $json['intent']);
        foreach (['query', 'route', 'intent', 'results', 'products', 'diagnosis', 'stats'] as $clave) {
            $this->assertArrayHasKey($clave, $json, "falta la clave «{$clave}» en la respuesta del motor");
        }
    }
}
