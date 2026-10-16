<?php

namespace Tests\Feature;

use App\Http\Controllers\Api\PurchaseProfilesController;
use Illuminate\Console\Scheduling\Schedule;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Schema;
use Tests\TestCase;

/**
 * «Perfiles de compra»: Gemini fuera de la venta (26-09-2026).
 *
 *  · anonymous-match (POS) nunca llama a Gemini ni espera una reconstrucción.
 *  · Caché vencida + candado de otro → responde al instante con lo último.
 *  · Sin valor + candado ocupado → matched:false sin reconstruir.
 *  · El comando nocturno clasifica, persiste, recuerda el fallo y recalcula.
 *  · El cron está registrado a las 04:40 Lima.
 *
 * Contra un Postgres DESECHABLE (crea sus tablas mínimas y las vacía):
 *
 *   PP_PRUEBA_DSN=postgres://postgres:pp@127.0.0.1:55444/pp_pruebas \
 *     php vendor/bin/phpunit tests/Feature/PerfilesCompraSinGeminiEnVentaTest.php
 *
 * Sin la variable se salta. Caché en memoria (array) y Gemini falso
 * (Http::fake): nada sale a la red.
 */
final class PerfilesCompraSinGeminiEnVentaTest extends TestCase
{
    private const CID = 1;
    private const CLAVE_BUILD = 'pp:build:v7:1:12';
    private const CANDADO = 'pp:build-candado:v7:1:12';
    private const NOMBRE_IA = 'CREMA MISTERIOSA X 30G';

    protected function setUp(): void
    {
        parent::setUp();
        $dsn = getenv('PP_PRUEBA_DSN') ?: '';
        if ($dsn === '') $this->markTestSkipped('sin PP_PRUEBA_DSN: se salta la prueba contra Postgres');
        $p = parse_url($dsn);
        config(['database.connections.pgsql' => array_merge(config('database.connections.pgsql'), [
            'host' => $p['host'] ?? '127.0.0.1', 'port' => $p['port'] ?? 5432,
            'database' => ltrim($p['path'] ?? '', '/'), 'username' => $p['user'] ?? 'postgres',
            'password' => $p['pass'] ?? '',
        ])]);
        config(['database.default' => 'pgsql']);
        DB::purge('pgsql');

        // Caché en memoria, con candados (ArrayLock). Este proyecto no define
        // el store 'array' en config/cache.php: se añade aquí.
        config(['cache.stores.array' => ['driver' => 'array', 'serialize' => true], 'cache.default' => 'array']);
        Cache::setDefaultDriver('array');

        $this->esquema();
        $this->sembrar();
        app()->instance('tenant', (object) ['id' => self::CID]);
        $this->clave('clave-falsa-de-prueba');
    }

    protected function tearDown(): void
    {
        $this->clave(null);
        parent::tearDown();
    }

    // ── POS ─────────────────────────────────────────────────────────────────

    public function test_anonymous_match_no_llama_a_gemini_ni_espera(): void
    {
        $this->geminiLento();

        // Sin ningún valor: el POS no espera; la reconstrucción va DESPUÉS de
        // la respuesta (terminating), y sin Gemini.
        [$r, $seg] = $this->match();
        $this->assertSame(['matched' => false, 'reason' => 'profiles_not_ready'], $r);
        $this->assertLessThan(1.0, $seg);
        $this->assertNull(Cache::get(self::CLAVE_BUILD), 'aún no se reconstruyó: fue diferido');

        $this->app->terminate(); // «después de enviar la respuesta»
        $snap = Cache::get(self::CLAVE_BUILD);
        $this->assertIsArray($snap);
        $this->assertGreaterThan(time() + 7 * 3600, $snap['fresco_hasta'], 'frescura de 8 h');

        [$r] = $this->match();
        $this->assertTrue($r['matched']);
        $this->assertSame(2, count($r['match']['products']));
        Http::assertNothingSent();

        // El producto sin catálogo quedó con la heurística, no con la IA.
        $p102 = collect($snap['data']['perfiles'][0]['productos'])->firstWhere('product_id', 102);
        $this->assertSame('desconocido', $p102['tipo']);
        $this->assertSame(0, $snap['data']['resumen']['kpis']['productos_clasificados_ia']);
    }

    public function test_cache_vencida_con_candado_ajeno_sirve_lo_ultimo_al_instante(): void
    {
        $this->precalentar();
        $this->vencer();
        $this->geminiLento();

        $ajeno = Cache::lock(self::CANDADO, 120);
        $this->assertTrue($ajeno->get(), 'otro proceso reconstruye');

        [$r, $seg] = $this->match();
        $this->assertTrue($r['matched'], 'recibe el valor vencido');
        $this->assertLessThan(0.5, $seg);
        $this->app->terminate();
        $this->assertLessThanOrEqual(time(), Cache::get(self::CLAVE_BUILD)['fresco_hasta'], 'no reconstruyó: el candado era de otro');
        Http::assertNothingSent();

        // Las pantallas tampoco esperan: devuelven lo último.
        $res = app(PurchaseProfilesController::class)->summary(Request::create('/x', 'GET', ['months' => 12]));
        $this->assertSame(200, $res->getStatusCode());
        $ajeno->release();
    }

    public function test_sin_valor_y_candado_ocupado_responde_sin_coincidencia(): void
    {
        $ajeno = Cache::lock(self::CANDADO, 120);
        $this->assertTrue($ajeno->get());

        [$r, $seg] = $this->match();
        $this->assertSame(['matched' => false, 'reason' => 'profiles_not_ready'], $r);
        $this->assertLessThan(0.5, $seg);
        $this->app->terminate();
        $this->assertNull(Cache::get(self::CLAVE_BUILD), 'no reconstruyó');

        $res = app(PurchaseProfilesController::class)->summary(Request::create('/x', 'GET', ['months' => 12]));
        $this->assertSame(503, $res->getStatusCode(), 'la pantalla dice «recalculando», no espera');
        $ajeno->release();
    }

    public function test_cache_vencida_con_candado_libre_la_rehace_una_pantalla_sin_gemini(): void
    {
        $this->precalentar();
        $this->vencer();
        $this->geminiLento();

        $t = microtime(true);
        $res = app(PurchaseProfilesController::class)->index(Request::create('/x', 'GET', ['months' => 12]));
        $this->assertLessThan(5.0, microtime(true) - $t);
        $this->assertSame(200, $res->getStatusCode());
        $this->assertGreaterThan(time() + 7 * 3600, Cache::get(self::CLAVE_BUILD)['fresco_hasta']);
        Http::assertNothingSent();
    }

    public function test_formato_anterior_de_la_cache_se_sirve_como_vencido(): void
    {
        $this->precalentar();
        $legado = Cache::get(self::CLAVE_BUILD)['data']; // el array de build() a secas, como antes del cambio
        Cache::put(self::CLAVE_BUILD, $legado, 2700);
        $ajeno = Cache::lock(self::CANDADO, 120);
        $ajeno->get();

        [$r] = $this->match();
        $this->assertTrue($r['matched']);
        $ajeno->release();
    }

    public function test_excluir_vence_sin_borrar_y_la_siguiente_lo_aplica(): void
    {
        $data = $this->precalentar();
        $id = $data['perfiles'][0]['id'];
        $ctrl = app(PurchaseProfilesController::class);
        $ctrl->excluir(Request::create('/x', 'POST', ['motivo' => 'personal']), $id);

        $this->assertIsArray(Cache::get(self::CLAVE_BUILD), 'el valor anterior sigue ahí para el POS');
        $res = $ctrl->index(Request::create('/x', 'GET', ['months' => 12]));
        $this->assertSame(0, $res->getData(true)['total'], 'la exclusión se aplicó al recalcular');
    }

    // ── Corrida nocturna ────────────────────────────────────────────────────

    public function test_comando_nocturno_clasifica_persiste_y_recalcula(): void
    {
        Http::fake(['generativelanguage.googleapis.com/*' => function ($req) {
            $prompt = $req->data()['contents'][0]['parts'][0]['text'] ?? '';
            if (str_contains($prompt, 'Clasifica cada producto')) {
                return Http::response(['candidates' => [['content' => ['parts' => [['text' => json_encode([
                    ['id' => 102, 'tipo' => 'cronico', 'condicion' => 'Dermatitis', 'ciclo_dias' => 30, 'mensaje' => 'Ya toca tu crema.'],
                ])]]]]]]);
            }
            return Http::response(['candidates' => [['content' => ['parts' => [['text' => 'Lectura IA de prueba.']]]]]]);
        }]);

        $this->artisan('perfiles:clasificar-productos', ['--pausa' => 0])->assertExitCode(0);

        $fila = DB::table('perfiles_compra_clasificacion')->where('company_id', self::CID)->where('clave', md5(self::NOMBRE_IA))->first();
        $this->assertNotNull($fila, 'persistida en la tabla');
        $this->assertSame(['cronico', 'Dermatitis', 30], [$fila->tipo, $fila->condicion, (int) $fila->ciclo_dias]);

        $snap = Cache::get(self::CLAVE_BUILD);
        $this->assertGreaterThan(time() + 7 * 3600, $snap['fresco_hasta'], 'recalculó la caché');
        $this->assertSame(1, $snap['data']['resumen']['kpis']['productos_clasificados_ia']);
        $this->assertSame('Lectura IA de prueba.', Cache::get('pp:lectura:v7:1:12'));
        Http::assertSentCount(2); // un lote + la lectura

        // Una petición posterior usa lo guardado (tabla), sin Gemini, aunque
        // la caché se haya perdido entera.
        Cache::flush();
        Http::fake();
        $this->match();
        $this->app->terminate();
        $p102 = collect(Cache::get(self::CLAVE_BUILD)['data']['perfiles'][0]['productos'])->firstWhere('product_id', 102);
        $this->assertSame(['cronico', 'Dermatitis'], [$p102['tipo'], $p102['condicion']]);
        Http::assertNothingSent();
    }

    public function test_comando_nocturno_recuerda_el_fallo_y_lo_registra_con_el_cuerpo(): void
    {
        Log::spy();
        Http::fake(['generativelanguage.googleapis.com/*' => Http::response(['error' => ['code' => 503, 'message' => 'The model is overloaded.']], 503)]);

        $this->artisan('perfiles:clasificar-productos', ['--company' => self::CID, '--pausa' => 0])->assertExitCode(0);
        Http::assertSentCount(2); // flash-lite + gemma; sin clave de respaldo
        Log::shouldHaveReceived('warning')->withArgs(fn ($m) => str_contains($m, 'gemini-3.1-flash-lite: HTTP 503') && str_contains($m, 'overloaded'));
        Log::shouldHaveReceived('warning')->withArgs(fn ($m) => str_contains($m, 'no se reintenta hasta la próxima noche'));
        $this->assertIsArray(Cache::get('pp:clasif-fallo:1'));
        $this->assertGreaterThan(time() + 7 * 3600, Cache::get(self::CLAVE_BUILD)['fresco_hasta'], 'recalcula igual, con la heurística');

        // Segunda corrida la misma noche: no insiste.
        $this->artisan('perfiles:clasificar-productos', ['--company' => self::CID, '--pausa' => 0])
            ->expectsOutputToContain('IA omitida_por_fallo')->assertExitCode(0);
        Http::assertSentCount(2);

        // --forzar sí vuelve a intentarlo.
        $this->artisan('perfiles:clasificar-productos', ['--company' => self::CID, '--pausa' => 0, '--forzar' => true])->assertExitCode(0);
        Http::assertSentCount(4);
    }

    public function test_el_log_de_gemini_no_lleva_la_api_key(): void
    {
        Log::spy();
        // El mensaje por defecto de Guzzle/Laravel termina en «for <URL completa>»,
        // y la URL lleva ?key=… — es lo que acababa en laravel.log.
        Http::fake(['*' => Http::failedConnection()]);
        $this->artisan('perfiles:clasificar-productos', ['--company' => self::CID, '--pausa' => 0])->assertExitCode(0);
        Log::shouldHaveReceived('warning')->withArgs(fn ($m) => str_contains($m, 'cURL error') && str_contains($m, 'key=***'));
        Log::shouldNotHaveReceived('warning', [\Mockery::pattern('/clave-falsa-de-prueba/')]);
    }

    public function test_cron_registrado_a_las_0440_lima(): void
    {
        $ev = collect(app(Schedule::class)->events())->first(fn ($e) => str_contains((string) $e->command, 'perfiles:clasificar-productos'));
        $this->assertNotNull($ev, 'el comando está en el scheduler');
        $this->assertSame('40 4 * * *', $ev->expression);
        $this->assertSame('America/Lima', $ev->timezone);
        $this->assertTrue($ev->withoutOverlapping);
        $this->assertTrue($ev->runInBackground);
        $this->assertTrue($ev->filtersPass($this->app), 'hay una empresa con la app');

        DB::table('core_app_installations')->update(['status' => 'paused']);
        $this->assertFalse($ev->filtersPass($this->app), 'sin la app no lanza el proceso');
    }

    public function test_migracion_idempotente(): void
    {
        $m = $this->migracion();
        $m->up();
        $m->up();
        $this->assertTrue(Schema::hasTable('perfiles_compra_clasificacion'));
    }

    // ── Andamiaje ───────────────────────────────────────────────────────────

    private function match(): array
    {
        $req = Request::create('/api/apphub/apps/customers-repurchase/anonymous-match?months=12', 'POST', [
            'items' => [['product_id' => 101, 'qty' => 1], ['product_id' => 102, 'qty' => 1]], 'total' => 45,
        ]);
        $t = microtime(true);
        $res = app(PurchaseProfilesController::class)->anonymousMatch($req);
        return [$res->getData(true), microtime(true) - $t];
    }

    private function precalentar(): array
    {
        $res = app(PurchaseProfilesController::class)->index(Request::create('/x', 'GET', ['months' => 12]));
        $this->assertSame(200, $res->getStatusCode());
        $this->assertGreaterThan(0, $res->getData(true)['total'], 'los datos sembrados forman un perfil');
        return Cache::get(self::CLAVE_BUILD)['data'];
    }

    private function vencer(): void
    {
        $s = Cache::get(self::CLAVE_BUILD);
        $s['fresco_hasta'] = time() - 1;
        Cache::put(self::CLAVE_BUILD, $s, 172800);
    }

    /** Gemini que tarda 25 s y cae por timeout: si alguien lo llama, se nota. */
    private function geminiLento(): void
    {
        Http::fake(function ($req) {
            sleep(25);
            return (Http::failedConnection('cURL error 28: Operation timed out after 25001 milliseconds with 0 bytes received'))($req);
        });
    }

    private function clave(?string $v): void
    {
        foreach (['GEMINI_API_KEY', 'GEMINI_API_KEY_FALLBACK'] as $k) { unset($_ENV[$k], $_SERVER[$k]); putenv($k); }
        if ($v !== null) { $_ENV['GEMINI_API_KEY'] = $_SERVER['GEMINI_API_KEY'] = $v; putenv("GEMINI_API_KEY={$v}"); }
    }

    private function esquema(): void
    {
        $s = Schema::connection('pgsql');
        if (! $s->hasTable('core_app_installations')) $s->create('core_app_installations', function ($t) {
            $t->id(); $t->unsignedBigInteger('company_id')->nullable(); $t->unsignedBigInteger('app_id')->nullable();
            $t->string('app_slug'); $t->string('status')->default('active'); $t->json('settings')->nullable(); $t->timestamps();
        });
        if (! $s->hasTable('products')) $s->create('products', function ($t) {
            $t->id(); $t->unsignedBigInteger('company_id')->nullable(); $t->string('name'); $t->decimal('cost', 12, 2)->default(0); $t->boolean('is_service')->default(false);
        });
        if (! $s->hasTable('sales')) $s->create('sales', function ($t) {
            $t->id(); $t->unsignedBigInteger('company_id'); $t->decimal('total', 12, 2)->default(0); $t->string('payment_method')->nullable();
            $t->unsignedBigInteger('customer_id')->nullable(); $t->string('customer_document')->nullable(); $t->string('customer_name')->nullable();
            $t->string('terminal_code')->nullable(); $t->string('status')->nullable(); $t->timestamps();
        });
        if (! $s->hasTable('sale_items')) $s->create('sale_items', function ($t) {
            $t->id(); $t->unsignedBigInteger('sale_id'); $t->unsignedBigInteger('product_id')->nullable(); $t->string('product_name')->nullable(); $t->decimal('qty', 12, 2)->default(1);
        });
        $this->migracion()->up();
    }

    private function migracion(): object
    {
        if (! class_exists('CreatePerfilesCompraClasificacionTable', false)) {
            require base_path('database/migrations/2026_09_26_000100_create_perfiles_compra_clasificacion_table.php');
        }
        return new \CreatePerfilesCompraClasificacionTable();
    }

    /** Un paciente anónimo: Losartán (catálogo) + una crema sin catálogo, cada 30 días. */
    private function sembrar(): void
    {
        foreach (['sale_items', 'sales', 'products', 'core_app_installations', 'perfiles_compra_clasificacion'] as $t) DB::table($t)->truncate();
        DB::table('core_app_installations')->insert(['company_id' => self::CID, 'app_slug' => 'customers-repurchase', 'status' => 'active', 'settings' => json_encode(['excluidos' => []])]);
        DB::table('products')->insert([
            ['id' => 101, 'company_id' => self::CID, 'name' => 'LOSARTAN 50MG X 30 TAB', 'cost' => 10, 'is_service' => false],
            ['id' => 102, 'company_id' => self::CID, 'name' => self::NOMBRE_IA, 'cost' => 12, 'is_service' => false],
        ]);
        for ($k = 5; $k >= 0; $k--) {
            $cuando = now()->subDays(10 + 30 * $k)->setTime(10, 15);
            $sid = DB::table('sales')->insertGetId(['company_id' => self::CID, 'total' => 45, 'payment_method' => 'efectivo',
                'customer_name' => 'PUBLICO EN GENERAL', 'status' => 'completado', 'created_at' => $cuando, 'updated_at' => $cuando]);
            DB::table('sale_items')->insert([
                ['sale_id' => $sid, 'product_id' => 101, 'product_name' => 'LOSARTAN 50MG X 30 TAB', 'qty' => 1],
                ['sale_id' => $sid, 'product_id' => 102, 'product_name' => self::NOMBRE_IA, 'qty' => 1],
            ]);
        }
    }
}
