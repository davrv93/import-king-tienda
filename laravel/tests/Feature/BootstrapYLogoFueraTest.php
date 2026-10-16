<?php

namespace Tests\Feature;

use App\Services\SunatGreenletService;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Facades\Schema;
use Tests\TestCase;

/**
 * Plan de rendimiento 2.3 y 2.4 (10-10-2026). Contrato: docs/perf/CONTRATO-BOOTSTRAP.md.
 *
 *  · GET /api/bootstrap junta el arranque de la SPA en una respuesta, pasa por
 *    oauth+tenant+branch, da ETag/304 y una pieza que revienta NO tumba el resto.
 *  · El logo en base64 sale de /oauth/token, /auth/me, /companies y
 *    eule_companies_v1; queda `logoUrl` con la misma versión que /public/company.
 *    `?with_logo=1` lo devuelve.
 *  · PUT /companies/{id} con `logoData: ''` (plantilla del front) ya no borra el
 *    logo; `quitarLogo: true` sí.
 *  · PUT /app-state guarda lo enviado: '' no pasa a null (eso provocaba el PUT
 *    de eule_companies_v1 en cada arranque) y `{}` no vuelve como `[]`.
 *
 * Base SQLite en memoria con las tablas justas, como PublicCompanyImagenesTest:
 * se prueba el contrato HTTP, no las consultas de Postgres. La tabla de apps del
 * hub NO se crea a propósito: su pieza falla y debe salir en `errores`.
 */
final class BootstrapYLogoFueraTest extends TestCase
{
    private const PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

    private int $empresa;
    private int $admin;
    private string $token = 'token-de-prueba-bootstrap';
    private string $logo;

    protected function setUp(): void
    {
        parent::setUp();
        config([
            'database.connections.prueba_boot' => ['driver' => 'sqlite', 'database' => ':memory:', 'prefix' => ''],
            'database.default' => 'prueba_boot',
            'oauth.client_id' => 'cliente-prueba',
            'oauth.client_secret' => 'secreto-prueba',
        ]);
        DB::purge('prueba_boot');

        // Nada de SUNAT real al guardar la empresa.
        $this->app->instance(SunatGreenletService::class, new class extends SunatGreenletService {
            public function saveConfig(array $data): array { return []; }
        });

        Schema::create('companies', function (Blueprint $t) {
            $t->increments('id');
            $t->string('slug');
            $t->string('nombre_comercial')->nullable();
            $t->string('razon_social')->nullable();
            $t->string('ruc')->nullable();
            $t->text('logo_data')->nullable();
            $t->string('accent_color')->nullable();
            $t->text('login_bg_image')->nullable();
            $t->string('login_style')->nullable();
            $t->string('login_animation')->nullable();
            $t->text('config_json')->nullable();
            $t->string('business_type')->nullable();
            $t->string('domain_alias')->nullable();
            $t->string('sunat_cert_path')->nullable();
            $t->boolean('is_active')->default(true);
            $t->timestamps();
        });
        Schema::create('users', function (Blueprint $t) {
            $t->increments('id');
            $t->string('name');
            $t->string('email');
            $t->string('password');
            $t->string('role');
            $t->boolean('is_active')->default(true);
            $t->integer('company_id')->nullable();
            $t->text('branch_ids')->nullable();
            $t->timestamps();
        });
        Schema::create('oauth_access_tokens', function (Blueprint $t) {
            $t->string('id')->primary();
            $t->integer('user_id');
            $t->integer('company_id')->nullable();
            $t->string('client_id')->nullable();
            $t->string('name')->nullable();
            $t->text('scopes')->nullable();
            $t->boolean('revoked')->default(false);
            $t->timestamp('expires_at')->nullable();
            $t->timestamp('last_used_at')->nullable();
            $t->timestamps();
        });
        Schema::create('app_state', function (Blueprint $t) {
            $t->increments('id');
            $t->integer('user_id');
            $t->string('state_key', 120);
            $t->text('state_value')->nullable();
            $t->timestamps();
            $t->unique(['user_id', 'state_key']);
        });

        $this->logo = 'data:image/png;base64,' . self::PNG_B64;
        $this->empresa = (int) DB::table('companies')->insertGetId([
            'slug' => 'jmdboticas', 'nombre_comercial' => 'Farmaconfianza', 'razon_social' => 'JMD SAC',
            'ruc' => '20999000001', 'logo_data' => $this->logo, 'accent_color' => '#0f766e',
            'login_bg_image' => 'data:image/jpeg;base64,/9j/4AAQ', 'business_type' => 'farmacia',
            'config_json' => json_encode(['loginGiro' => 'farmacia']), 'is_active' => true,
        ]);
        $this->admin = (int) DB::table('users')->insertGetId([
            'name' => 'Admin', 'email' => 'admin@prueba.test', 'password' => Hash::make('clave123'),
            'role' => 'admin', 'is_active' => true, 'company_id' => $this->empresa,
        ]);
        DB::table('oauth_access_tokens')->insert([
            'id' => hash('sha256', $this->token), 'user_id' => $this->admin, 'company_id' => $this->empresa,
            'client_id' => 'cliente-prueba', 'scopes' => json_encode(['*']), 'revoked' => false,
            'expires_at' => now()->addHour(),
        ]);
    }

    private function cabeceras(array $extra = []): array
    {
        return $extra + ['Authorization' => 'Bearer ' . $this->token, 'X-Tenant-Slug' => 'jmdboticas', 'Accept' => 'application/json'];
    }

    private function version(string $raw): string
    {
        return substr(hash('sha256', $raw), 0, 16);
    }

    private function guardarEstado(string $clave, $valor): void
    {
        DB::table('app_state')->insert([
            'user_id' => $this->admin, 'state_key' => $clave, 'state_value' => json_encode($valor),
            'created_at' => now(), 'updated_at' => now(),
        ]);
    }

    /* ─────────────────────────────── /bootstrap ─────────────────────────────── */

    public function test_bootstrap_junta_el_arranque_sin_logo_y_tolera_piezas_rotas(): void
    {
        $this->guardarEstado('pjg_view', 'dashboard');
        $this->guardarEstado('eule_companies_v1', [['id' => $this->empresa, 'slug' => 'jmdboticas', 'logoData' => $this->logo, 'loginBgImage' => 'x']]);
        $this->guardarEstado('pjg_pos_cash_session_selected_20999000001', '42');

        $r = $this->withHeaders($this->cabeceras())->get('/api/bootstrap');

        $r->assertOk();
        $j = $r->json();
        $this->assertSame(1, $j['version']);

        // me == /auth/me sin base64
        $this->assertSame($this->admin, $j['me']['id']);
        $this->assertSame('jmdboticas', $j['me']['company']['slug']);
        $this->assertArrayNotHasKey('logoData', $j['me']['company']);
        $this->assertSame('/public/company/logo?v=' . $this->version($this->logo), $j['me']['company']['logoUrl']);

        // companies == /companies sin base64
        $this->assertCount(1, $j['companies']);
        $this->assertArrayNotHasKey('logoData', $j['companies'][0]);
        $this->assertArrayNotHasKey('loginBgImage', $j['companies'][0]);
        $this->assertSame('/public/company/logo?v=' . $this->version($this->logo), $j['companies'][0]['logoUrl']);
        $this->assertNotNull($j['companies'][0]['loginBgUrl']);

        // app_state: todas las claves de arranque, con el formato de GET /app-state/<k>
        $as = $j['app_state'];
        $this->assertSame(['key' => 'pjg_view', 'value' => 'dashboard', 'persisted' => true], $as['pjg_view']);
        $this->assertSame(['key' => 'botica_theme', 'value' => null, 'persisted' => false], $as['botica_theme']);
        foreach (\App\Http\Controllers\Api\BootstrapController::CLAVES_ARRANQUE as $k) {
            $this->assertArrayHasKey($k, $as, "falta la clave de arranque $k");
        }
        $this->assertSame('42', $as['pjg_pos_cash_session_selected_20999000001']['value']);
        $empresaGuardada = $as['eule_companies_v1']['value'][0];
        $this->assertArrayNotHasKey('logoData', $empresaGuardada);
        $this->assertArrayNotHasKey('loginBgImage', $empresaGuardada);
        $this->assertSame('/public/company/logo?v=' . $this->version($this->logo), $empresaGuardada['logoUrl']);

        // La tabla del hub no existe aquí: esa pieza va en null y el resto sale.
        $this->assertNull($j['apphub_installed']);
        $this->assertArrayHasKey('apphub_installed', $j['errores']);
        $this->assertArrayHasKey('stock_riesgo_config', $j);

        // Nada de base64 en todo el cuerpo.
        $this->assertStringNotContainsString(self::PNG_B64, $r->getContent());
    }

    public function test_bootstrap_da_etag_y_304(): void
    {
        $r = $this->withHeaders($this->cabeceras())->get('/api/bootstrap');
        $r->assertOk();
        $etag = $r->headers->get('ETag');
        $this->assertNotEmpty($etag);
        $this->assertStringStartsWith('W/"', $etag);
        $this->assertStringContainsString('private', (string) $r->headers->get('Cache-Control'));
        $this->assertStringContainsString('no-cache', (string) $r->headers->get('Cache-Control'));

        $r2 = $this->withHeaders($this->cabeceras(['If-None-Match' => $etag]))->get('/api/bootstrap');
        $r2->assertStatus(304);

        // Cambia un estado → cambia el ETag.
        $this->guardarEstado('pjg_view', 'pos');
        $r3 = $this->withHeaders($this->cabeceras(['If-None-Match' => $etag]))->get('/api/bootstrap');
        $r3->assertOk();
        $this->assertNotSame($etag, $r3->headers->get('ETag'));
    }

    public function test_bootstrap_con_keys_y_with_logo(): void
    {
        $r = $this->withHeaders($this->cabeceras())->get('/api/bootstrap?keys=pjg_view,mi_clave,%20,pjg_view&with_logo=1');
        $r->assertOk();
        $this->assertSame(['pjg_view', 'mi_clave'], array_keys($r->json('app_state')));
        $this->assertSame($this->logo, $r->json('me.company.logoData'));
        $this->assertSame($this->logo, $r->json('companies.0.logoData'));
    }

    public function test_bootstrap_sin_token_es_401(): void
    {
        $this->withHeaders(['X-Tenant-Slug' => 'jmdboticas', 'Accept' => 'application/json'])
            ->get('/api/bootstrap')->assertStatus(401);
    }

    /* ─────────────────────────── logo fuera del JSON ─────────────────────────── */

    public function test_auth_me_y_companies_sin_base64_salvo_with_logo(): void
    {
        $me = $this->withHeaders($this->cabeceras())->get('/api/auth/me');
        $me->assertOk();
        $this->assertArrayNotHasKey('logoData', $me->json('company'));
        $this->assertSame('/public/company/logo?v=' . $this->version($this->logo), $me->json('company.logoUrl'));

        $this->assertSame($this->logo, $this->withHeaders($this->cabeceras())->get('/api/auth/me?with_logo=1')->json('company.logoData'));

        $c = $this->withHeaders($this->cabeceras())->get('/api/companies');
        $c->assertOk();
        $this->assertArrayNotHasKey('logoData', $c->json('0'));
        $this->assertArrayNotHasKey('loginBgImage', $c->json('0'));
        $this->assertSame($this->logo, $this->withHeaders($this->cabeceras())->get('/api/companies?with_logo=1')->json('0.logoData'));

        $cur = $this->withHeaders($this->cabeceras())->get('/api/companies/current');
        $this->assertArrayNotHasKey('logoData', $cur->json());
        $this->assertNotNull($cur->json('logoUrl'));
    }

    public function test_oauth_token_sin_base64_salvo_with_logo(): void
    {
        $cuerpo = ['grant_type' => 'password', 'client_id' => 'cliente-prueba', 'client_secret' => 'secreto-prueba',
                   'username' => 'admin@prueba.test', 'password' => 'clave123'];

        $r = $this->withHeaders(['X-Tenant-Slug' => 'jmdboticas'])->postJson('/api/oauth/token', $cuerpo);
        $r->assertOk();
        $this->assertArrayNotHasKey('logoData', $r->json('company'));
        $this->assertSame('/public/company/logo?v=' . $this->version($this->logo), $r->json('company.logoUrl'));

        $r2 = $this->withHeaders(['X-Tenant-Slug' => 'jmdboticas'])->postJson('/api/oauth/token?with_logo=1', $cuerpo);
        $this->assertSame($this->logo, $r2->json('company.logoData'));
    }

    public function test_put_company_con_logo_vacio_no_borra_y_quitar_logo_si(): void
    {
        // Lo que manda el front: plantilla con logoData '' + logoUrl de eco.
        $put = $this->withHeaders($this->cabeceras())->putJson('/api/companies/' . $this->empresa, [
            'nombreComercial' => 'Farmaconfianza 2', 'logoData' => '', 'loginBgImage' => '',
            'logoUrl' => '/public/company/logo?v=abc', 'loginBgUrl' => null,
        ]);
        $put->assertOk();
        $fila = DB::table('companies')->where('id', $this->empresa)->first();
        $this->assertSame('Farmaconfianza 2', $fila->nombre_comercial);
        $this->assertSame($this->logo, $fila->logo_data, 'un logoData vacío no debe borrar el logo');
        $this->assertNotEmpty($fila->login_bg_image);
        $cfg = json_decode((string) $fila->config_json, true);
        $this->assertArrayNotHasKey('logoUrl', $cfg);
        $this->assertArrayNotHasKey('loginBgUrl', $cfg);
        $this->assertArrayNotHasKey('logoData', $put->json());

        // Logo nuevo: se guarda.
        $nuevo = 'data:image/png;base64,' . base64_encode('otro');
        $this->withHeaders($this->cabeceras())->putJson('/api/companies/' . $this->empresa, ['logoData' => $nuevo])->assertOk();
        $this->assertSame($nuevo, DB::table('companies')->where('id', $this->empresa)->value('logo_data'));

        // Quitar a propósito.
        $this->withHeaders($this->cabeceras())->putJson('/api/companies/' . $this->empresa, ['quitarLogo' => true])->assertOk();
        $fila = DB::table('companies')->where('id', $this->empresa)->first();
        $this->assertNull($fila->logo_data);
        $this->assertArrayNotHasKey('quitarLogo', json_decode((string) $fila->config_json, true));

        // Cliente con ?with_logo=1 (tiene la imagen real): '' SÍ quita, como antes.
        $this->withHeaders($this->cabeceras())->putJson('/api/companies/' . $this->empresa . '?with_logo=1', ['loginBgImage' => ''])->assertOk();
        $this->assertNull(DB::table('companies')->where('id', $this->empresa)->value('login_bg_image'));
    }

    /* ─────────────────────────────── app-state ─────────────────────────────── */

    public function test_put_app_state_guarda_lo_enviado_y_quita_logos_de_empresas(): void
    {
        $valor = ['direccion' => '', 'nombre' => ' con espacios ', 'vacio' => new \stdClass(), 'lista' => []];
        $this->withHeaders($this->cabeceras())->putJson('/api/app-state/mi_estado', ['value' => $valor])->assertOk();

        $crudo = DB::table('app_state')->where('state_key', 'mi_estado')->value('state_value');
        $this->assertSame('{"direccion":"","nombre":" con espacios ","vacio":{},"lista":[]}', $crudo);

        $leido = $this->withHeaders($this->cabeceras())->get('/api/app-state/mi_estado');
        $this->assertSame('{"key":"mi_estado","value":{"direccion":"","nombre":" con espacios ","vacio":{},"lista":[]},"persisted":true}', $leido->getContent());

        $this->withHeaders($this->cabeceras())->putJson('/api/app-state/eule_companies_v1', ['value' => [
            ['id' => 1, 'slug' => 'jmdboticas', 'logoData' => $this->logo, 'loginBgImage' => 'data:image/jpeg;base64,/9j/'],
        ]])->assertOk();
        $guardado = json_decode((string) DB::table('app_state')->where('state_key', 'eule_companies_v1')->value('state_value'), true);
        $this->assertArrayNotHasKey('logoData', $guardado[0]);
        $this->assertArrayNotHasKey('loginBgImage', $guardado[0]);
        $this->assertSame('/public/company/logo?v=' . $this->version($this->logo), $guardado[0]['logoUrl']);
        $this->assertSame('jmdboticas', $guardado[0]['slug']);
    }
}
