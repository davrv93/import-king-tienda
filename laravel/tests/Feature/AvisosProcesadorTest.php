<?php

namespace Tests\Feature;

use App\Support\Avisos\Cola;
use App\Support\Avisos\Procesador;
use App\Support\Avisos\V2Ciclo;
use App\Support\GlobalSetting;
use App\Support\WhatsApp;
use Illuminate\Http\Client\ConnectionException;
use Illuminate\Http\Client\Request as PeticionSaliente;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Http;
use Tests\TestCase;

/**
 * Quién procesa WhatsApp (PHP o el pod Go) según la PANTALLA, y el ciclo de la
 * app v2 en el Hub.
 *
 * Contra el Postgres de pruebas del pod (esquema Laravel completo), que es
 * donde viven las mismas claves que lee el pod:
 *
 *   POD_PRUEBA_DSN=postgres://postgres:pod@127.0.0.1:55433/pod_pruebas \
 *     php vendor/bin/phpunit tests/Feature/AvisosProcesadorTest.php
 *
 * Sin la variable se salta. Las claves globales que toca se restauran al
 * terminar; las empresas son ids ficticios (99xxxx) sin fila en companies.
 * Nada sale a la red: Http::fake y el modo prueba de WhatsApp.
 */
final class AvisosProcesadorTest extends TestCase
{
    private const POD = 'http://pod-falso:8000';
    private const CID_GO = 990101;
    private const CID_NODE = 990102;

    private array $previos = [];

    protected function setUp(): void
    {
        parent::setUp();
        $dsn = getenv('POD_PRUEBA_DSN') ?: '';
        if ($dsn === '') $this->markTestSkipped('sin POD_PRUEBA_DSN: se salta la prueba contra Postgres');
        $p = parse_url($dsn);
        config(['database.connections.pgsql' => array_merge(config('database.connections.pgsql'), [
            'host' => $p['host'] ?? '127.0.0.1', 'port' => $p['port'] ?? 5432,
            'database' => ltrim($p['path'] ?? '', '/'), 'username' => $p['user'] ?? 'postgres',
            'password' => $p['pass'] ?? '',
        ])]);
        config(['database.default' => 'pgsql', 'services.pod_interno.url' => self::POD]);
        DB::purge('pgsql');

        foreach ([Procesador::CLAVE, Procesador::CLAVE_LATIDO] as $k) {
            $this->previos[$k] = DB::table('system_settings')->where('key', $k)->value('value');
        }
        foreach ([self::CID_GO => 'inst-proc-go', self::CID_NODE => 'inst-proc-node'] as $cid => $inst) {
            GlobalSetting::set("whatsapp.c{$cid}.enabled", '1');
            GlobalSetting::set("whatsapp.c{$cid}.instance", $inst);
            GlobalSetting::set("whatsapp.c{$cid}.destino", '51999000111');
        }
        WhatsApp::fijarMotor('inst-proc-go', 'go');
        WhatsApp::fijarMotor('inst-proc-node', 'node');
    }

    protected function tearDown(): void
    {
        if ($this->previos !== [] || getenv('POD_PRUEBA_DSN')) {
            foreach ($this->previos as $k => $v) {
                if ($v === null) DB::table('system_settings')->where('key', $k)->delete();
                else GlobalSetting::set($k, $v);
            }
            DB::table('system_settings')->where('key', 'like', 'whatsapp.c9901%')->delete();
            DB::table('system_settings')->whereIn('key', ['whatsapp.motor.inst-proc-go', 'whatsapp.motor.inst-proc-node'])->delete();
            DB::table('whatsapp_queue')->whereIn('company_id', [self::CID_GO, self::CID_NODE])->delete();
        }
        V2Ciclo::$transporte = null;
        WhatsApp::desactivarModoPrueba();
        parent::tearDown();
    }

    private function elegir(?string $v): void
    {
        if ($v === null) DB::table('system_settings')->where('key', Procesador::CLAVE)->delete();
        else GlobalSetting::set(Procesador::CLAVE, $v);
    }

    private function latir(int $haceSeg, bool $reenviaPhp = true): void
    {
        GlobalSetting::set(Procesador::CLAVE_LATIDO, json_encode(['t' => time() - $haceSeg, 'reenvia_php' => $reenviaPhp]));
    }

    public function test_sin_eleccion_todo_es_de_php(): void
    {
        $this->elegir(null);
        $this->latir(10);
        $this->assertSame('php', Procesador::elegido());
        $this->assertFalse(Procesador::goActivo());
        $this->assertFalse(Procesador::empresaEnGo(self::CID_GO));
        $this->assertTrue(Procesador::phpTieneTrabajo());
    }

    public function test_go_elegido_con_pod_vivo_reparte_por_servidor(): void
    {
        $this->elegir('1');
        $this->latir(30);
        $this->assertTrue(Procesador::goActivo());
        $this->assertTrue(Procesador::empresaEnGo(self::CID_GO), 'la de evolution-go es del pod');
        $this->assertFalse(Procesador::empresaEnGo(self::CID_NODE), 'la del Node sigue en PHP');

        $e = Procesador::estado(self::CID_NODE);
        $this->assertSame(['go', 'php', 'node'], [$e['elegido'], $e['efectivo'], $e['servidor']]);
        $this->assertStringContainsString('Evolution API', (string) $e['motivo']);
        $this->assertSame('go', Procesador::estado(self::CID_GO)['efectivo']);
    }

    public function test_pod_sin_latido_php_retoma_solo(): void
    {
        $this->elegir('1');
        $this->latir(Procesador::LATIDO_MAX_SEG + 60);
        $this->assertFalse(Procesador::goActivo(), 'sin latido fresco nadie se queda sin procesar: vuelve PHP');
        $this->assertFalse(Procesador::empresaEnGo(self::CID_GO));
        $e = Procesador::estado(self::CID_GO);
        $this->assertSame('php', $e['efectivo']);
        $this->assertStringContainsString('no da señales', (string) $e['motivo']);

        DB::table('system_settings')->where('key', Procesador::CLAVE_LATIDO)->delete();
        $this->assertStringContainsString('no está instalado', (string) Procesador::estado(self::CID_GO)['motivo']);
    }

    private function peticionEntrante(string $instancia, array $cabeceras = []): Request
    {
        $cuerpo = json_encode(['instance' => $instancia, 'data' => [
            'Info' => ['Chat' => '51988877766@s.whatsapp.net', 'IsFromMe' => false, 'ID' => 'W1'],
            'Message' => ['conversation' => 'hola'],
        ]]);
        $server = ['CONTENT_TYPE' => 'application/json'];
        foreach ($cabeceras as $k => $v) $server['HTTP_' . strtoupper(str_replace('-', '_', $k))] = $v;
        return Request::create('/api/public/whatsapp/entrante/tok', 'POST', [], [], [], $server, $cuerpo);
    }

    public function test_entrante_de_instancia_go_se_pasa_al_pod(): void
    {
        $this->elegir('1');
        $this->latir(5);
        Http::fake([self::POD . '/*' => Http::response(['ok' => true], 200)]);

        $this->assertTrue(Procesador::reenviarEntrante($this->peticionEntrante('inst-proc-go'), 'tok-123'));
        Http::assertSent(fn (PeticionSaliente $r) => $r->url() === self::POD . '/api/public/whatsapp/entrante/tok-123'
            && $r->header(Procesador::CABECERA_REENVIO) === ['php']
            && json_decode($r->body(), true)['instance'] === 'inst-proc-go');

        // La del Node, lo marcado por el pod y con PHP elegido: se atiende aquí.
        $this->assertFalse(Procesador::reenviarEntrante($this->peticionEntrante('inst-proc-node'), 'tok-123'));
        $this->assertFalse(Procesador::reenviarEntrante($this->peticionEntrante('inst-proc-go', [Procesador::CABECERA_REENVIO => 'go']), 'tok-123'));
        $this->elegir('0');
        $this->assertFalse(Procesador::reenviarEntrante($this->peticionEntrante('inst-proc-go'), 'tok-123'));
        Http::assertSentCount(1);
    }

    public function test_entrante_pod_caido_lo_atiende_php(): void
    {
        $this->elegir('1');
        $this->latir(5);
        Http::fake(fn () => throw new ConnectionException('cURL error 7: Failed to connect to pod-falso port 8000'));
        $this->assertFalse(Procesador::reenviarEntrante($this->peticionEntrante('inst-proc-go'), 'tok'));
    }

    public function test_entrante_pod_sin_capa_lo_atiende_php(): void
    {
        $this->elegir('1');
        $this->latir(5);
        Http::fake([self::POD . '/*' => Http::response(['message' => 'WhatsApp no está configurado en este pod'], 501)]);
        $this->assertFalse(Procesador::reenviarEntrante($this->peticionEntrante('inst-proc-go'), 'tok'));
    }

    public function test_entrante_pod_lento_se_da_por_entregado(): void
    {
        // Conectó y no contestó a tiempo: el pod lo tiene. Atenderlo también
        // aquí sería contestarle dos veces al cliente.
        $this->elegir('1');
        $this->latir(5);
        Http::fake(fn () => throw new ConnectionException('cURL error 28: Operation timed out after 10001 milliseconds with 0 bytes received'));
        $this->assertTrue(Procesador::reenviarEntrante($this->peticionEntrante('inst-proc-go'), 'tok'));
    }

    public function test_drenado_de_php_se_aparta_de_las_empresas_del_pod(): void
    {
        $this->elegir('1');
        $this->latir(5);
        foreach ([self::CID_GO, self::CID_NODE] as $cid) {
            DB::table('whatsapp_queue')->insert(['company_id' => $cid, 'aviso' => 'zz-proc', 'numero' => '51999000111',
                'texto' => "fila {$cid}", 'estado' => 'pendiente', 'intentos' => 0, 'created_at' => now(), 'updated_at' => now()]);
        }
        $excluir = [self::CID_GO];
        $this->assertContains(self::CID_GO, Procesador::empresasEnGoConCola());
        $this->assertNotContains(self::CID_NODE, Procesador::empresasEnGoConCola());

        $_ENV['EVOLUTION_GO_URL'] = $_SERVER['EVOLUTION_GO_URL'] = 'http://evolution-go.prueba';
        $_ENV['EVOLUTION_GO_API_KEY'] = $_SERVER['EVOLUTION_GO_API_KEY'] = 'clave-prueba';
        putenv('EVOLUTION_GO_URL=http://evolution-go.prueba');
        putenv('EVOLUTION_GO_API_KEY=clave-prueba');
        WhatsApp::activarModoPrueba();
        try {
            $r = Cola::drenar(50, 0, 0, self::CID_GO, null, $excluir);
            $this->assertSame(0, $r['enviados'], 'la cola del pod no la drena PHP');
            $r = Cola::drenar(50, 0, 0, self::CID_NODE, null, $excluir);
            $this->assertSame(1, $r['enviados'], 'la del Node sí');
        } finally {
            WhatsApp::desactivarModoPrueba();
            foreach (['EVOLUTION_GO_URL', 'EVOLUTION_GO_API_KEY'] as $k) { unset($_ENV[$k], $_SERVER[$k]); putenv($k); }
        }
        $this->assertSame('pendiente', DB::table('whatsapp_queue')->where('company_id', self::CID_GO)->value('estado'));
    }

    public function test_interruptor_de_la_pantalla(): void
    {
        $this->withoutMiddleware();
        app()->instance('tenant', (object) ['id' => self::CID_GO]);

        DB::table('system_settings')->where('key', Procesador::CLAVE_LATIDO)->delete();
        $this->putJson('/api/avisos/procesador', ['procesador' => 'go'])->assertStatus(422)
            ->assertJsonFragment(['message' => 'El motor Go no está instalado en esta instancia. Escríbele a soporte: no es algo que se pueda activar desde esta pantalla.']);
        $this->putJson('/api/avisos/procesador', ['procesador' => 'java'])->assertStatus(422);

        $this->latir(5);
        $this->putJson('/api/avisos/procesador', ['procesador' => 'go'])->assertOk()
            ->assertJsonPath('elegido', 'go')->assertJsonPath('efectivo', 'go');
        $this->assertSame('1', GlobalSetting::get(Procesador::CLAVE));

        $this->putJson('/api/avisos/procesador', ['procesador' => 'php'])->assertOk()
            ->assertJsonPath('elegido', 'php')->assertJsonPath('efectivo', 'php');
        $this->assertSame('0', GlobalSetting::get(Procesador::CLAVE));
        $this->getJson('/api/avisos/procesador')->assertOk()->assertJsonPath('pod.disponible', true);
    }

    public function test_v2_pausada_pausa_sus_flujos_y_activada_los_devuelve(): void
    {
        $llamadas = [];
        V2Ciclo::$transporte = function (string $m, string $ruta, ?array $c, string $inst) use (&$llamadas) {
            $llamadas[] = "{$m} {$ruta} @{$inst}";
            if ($m === 'GET') {
                return [200, ['data' => [['id' => 'f1', 'estado' => 'activo'], ['id' => 'f2', 'estado' => 'pausado']]], null];
            }
            return [200, ['message' => 'success'], null];
        };
        Cache::put('avisos-v2:' . self::CID_GO, true, 30);

        $r = V2Ciclo::alCambiarEstado(self::CID_GO, 'uninstalled');
        $this->assertSame(['f1'], $r['pausados']);
        $this->assertSame(['GET  @inst-proc-go', 'POST /f1/pausar @inst-proc-go'], $llamadas);
        $this->assertFalse(Cache::has('avisos-v2:' . self::CID_GO), 'la licencia cacheada se olvida en el acto');
        $this->assertSame('["f1"]', GlobalSetting::get('whatsapp.c' . self::CID_GO . '.v2.flujos_pausados'));

        $llamadas = [];
        $r = V2Ciclo::alCambiarEstado(self::CID_GO, 'active');
        $this->assertSame(['f1'], $r['reactivados']);
        $this->assertSame(['POST /f1/activar @inst-proc-go'], $llamadas);

        // Botica del Node: sus flujos no existen (viven en evolution-go).
        $llamadas = [];
        V2Ciclo::alCambiarEstado(self::CID_NODE, 'paused');
        $this->assertSame([], $llamadas);
    }
}
