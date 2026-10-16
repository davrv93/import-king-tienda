<?php

namespace Tests\Feature;

use Illuminate\Http\Client\ConnectionException;
use Illuminate\Http\Client\Request as PeticionSaliente;
use Illuminate\Support\Facades\Http;
use Tests\TestCase;

/**
 * /api/avisos/flujos* con el borde en motor PHP: Laravel reenvía al pod.
 *
 * El defecto de producción (26-09-2026): el GET casaba con el
 * `PUT /avisos/flujos` de la v1 y Laravel contestaba 405 «The GET method is
 * not supported for route api/avisos/flujos». Estas pruebas fijan que el GET
 * llega al pod, que se reenvía lo necesario para que el pod autentique y
 * resuelva empresa, que el PUT de la v1 sigue siendo de Laravel y que un pod
 * ausente da 503 legible, nunca 500.
 *
 * Sin base de datos: se quitan los middleware (oauth/tenant/branch/role) y se
 * falsea el pod con Http::fake. Lo que se prueba es el ruteo y el reenvío.
 */
final class FlujosProxyTest extends TestCase
{
    private const POD = 'http://pod-falso:8000';

    protected function setUp(): void
    {
        parent::setUp();
        $this->withoutMiddleware();
        config(['services.pod_interno.url' => self::POD]);
    }

    public function test_get_lista_llega_al_pod_y_no_da_405(): void
    {
        Http::fake([self::POD . '/*' => Http::response(['data' => [['id' => 'f1']]], 200)]);

        $this->withHeaders([
            'Authorization' => 'Bearer tok-de-prueba',
            'X-Tenant-Slug' => 'boticalima2',
            'X-Branch-Id'   => '3',
            'X-Forwarded-For' => '190.1.2.3',
        ])->getJson('/api/avisos/flujos')
            ->assertStatus(200)
            ->assertExactJson(['data' => [['id' => 'f1']]]);

        Http::assertSent(function (PeticionSaliente $r) {
            return $r->method() === 'GET'
                && $r->url() === self::POD . '/api/avisos/flujos'
                && $r->header('Authorization') === ['Bearer tok-de-prueba']
                && $r->header('X-Tenant-Slug') === ['boticalima2']
                && $r->header('X-Branch-Id') === ['3']
                && str_starts_with($r->header('X-Forwarded-For')[0] ?? '', '190.1.2.3');
        });
    }

    public function test_subrutas_metodo_query_y_cuerpo_tal_cual(): void
    {
        Http::fake([self::POD . '/*' => Http::response(['ok' => true], 200)]);

        $this->call('GET', '/api/avisos/flujos/abc-123/runs?estado=activo')->assertOk();
        $this->postJson('/api/avisos/flujos/abc-123/enviar', ['remitentes' => ['51999']])->assertOk();
        $this->putJson('/api/avisos/flujos/abc-123', ['nombre' => 'x'])->assertOk();
        $this->deleteJson('/api/avisos/flujos/abc-123')->assertOk();
        $this->postJson('/api/avisos/flujos/probar', ['nodos' => []])->assertOk();

        Http::assertSent(fn ($r) => $r->method() === 'GET'
            && $r->url() === self::POD . '/api/avisos/flujos/abc-123/runs?estado=activo');
        Http::assertSent(fn ($r) => $r->method() === 'POST'
            && $r->url() === self::POD . '/api/avisos/flujos/abc-123/enviar'
            && json_decode($r->body(), true) === ['remitentes' => ['51999']]
            && str_contains($r->header('Content-Type')[0] ?? '', 'application/json'));
        Http::assertSent(fn ($r) => $r->method() === 'PUT' && $r->url() === self::POD . '/api/avisos/flujos/abc-123');
        Http::assertSent(fn ($r) => $r->method() === 'DELETE' && $r->url() === self::POD . '/api/avisos/flujos/abc-123');
        Http::assertSent(fn ($r) => $r->method() === 'POST' && $r->url() === self::POD . '/api/avisos/flujos/probar');
    }

    public function test_estado_y_cuerpo_del_pod_sin_tocar(): void
    {
        Http::fake([self::POD . '/*' => Http::response('{"error":"def inválida"}', 400, ['Content-Type' => 'application/json'])]);

        $r = $this->postJson('/api/avisos/flujos', ['nombre' => '']);
        $r->assertStatus(400);
        $this->assertSame('{"error":"def inválida"}', $r->getContent());
    }

    public function test_put_exacto_sigue_siendo_de_la_v1(): void
    {
        Http::fake();
        // El PUT sin id es el interruptor gerencia/facturas de AvisosController
        // (sin tenant resuelto contesta 400 «Empresa no resuelta»): no va al pod.
        $this->putJson('/api/avisos/flujos', ['gerencia' => true])->assertStatus(400);
        Http::assertNothingSent();
    }

    public function test_sin_url_de_pod_da_503(): void
    {
        config(['services.pod_interno.url' => null]);
        putenv('POD_INTERNO_URL=');
        Http::fake();

        $this->getJson('/api/avisos/flujos')
            ->assertStatus(503)
            ->assertExactJson(['message' => 'Los flujos no están disponibles en esta instancia.']);
        Http::assertNothingSent();
    }

    public function test_pod_caido_da_503_nunca_500(): void
    {
        Http::fake(fn () => throw new ConnectionException('cURL error 7: Failed to connect'));

        $this->getJson('/api/avisos/flujos')
            ->assertStatus(503)
            ->assertExactJson(['message' => 'Los flujos no están disponibles en esta instancia.']);
    }

    public function test_escritura_agotada_da_504_para_no_reintentar_a_ciegas(): void
    {
        Http::fake(fn () => throw new ConnectionException('cURL error 28: Operation timed out'));

        $this->postJson('/api/avisos/flujos/abc/enviar', ['remitentes' => []])->assertStatus(504);
    }

    public function test_pod_sin_whatsapp_501_se_traduce_a_503(): void
    {
        Http::fake([self::POD . '/*' => Http::response(['message' => 'WhatsApp no está configurado en este pod'], 501, ['X-Pjg-No-Portada' => '1'])]);

        $this->getJson('/api/avisos/flujos')->assertStatus(503);
    }

    public function test_subruta_con_puntos_no_casa(): void
    {
        Http::fake();
        $this->getJson('/api/avisos/flujos/..%2F..%2Fpublic%2Fflow%2Fx')->assertStatus(404);
        Http::assertNothingSent();
    }
}
