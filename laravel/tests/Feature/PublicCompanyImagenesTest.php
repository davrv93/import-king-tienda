<?php

namespace Tests\Feature;

use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;
use Tests\TestCase;

/**
 * F1.0 del plan de rendimiento del login (26-09-2026): el logo y el fondo del
 * login salen del JSON de /api/public/company y se sirven como archivos.
 *
 * Fija el contrato que usan el login Qwik y el pod Go:
 *   · el JSON sigue trayendo logoData/loginBgImage (el login React los lee);
 *   · ?sin_imagenes=1 los omite y deja sólo las URLs;
 *   · las URLs llevan ?v=<sha256[0:16] del valor guardado> — la MISMA cuenta
 *     que hace el pod Go (TestEmpresaPublicaImagenes en interno/api/ui_empresa_imagenes_test.go);
 *   · /logo y /login-bg devuelven binario con su Content-Type, ETag, 304 y
 *     caché de un año sólo cuando la versión pedida es la vigente;
 *   · un SVG sale con CSP sandbox (un logo con <script> no puede ejecutarse);
 *   · la empresa se resuelve por la cabecera del borde, nunca por ?slug=.
 *
 * Sin la base de pruebas de Postgres: una tabla `companies` mínima en SQLite en
 * memoria basta, porque lo que se prueba es la resolución y las cabeceras.
 */
final class PublicCompanyImagenesTest extends TestCase
{
    // PNG 1×1 transparente.
    private const PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

    protected function setUp(): void
    {
        parent::setUp();
        config([
            'database.connections.prueba_marca' => ['driver' => 'sqlite', 'database' => ':memory:', 'prefix' => ''],
            'database.default' => 'prueba_marca',
        ]);
        DB::purge('prueba_marca');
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
            $t->string('plan_id')->nullable();
            $t->string('business_type')->nullable();
            $t->string('domain_alias')->nullable();
            $t->boolean('is_active')->default(true);
        });
    }

    private function empresa(string $slug, array $extra = []): int
    {
        return (int) DB::table('companies')->insertGetId($extra + [
            'slug' => $slug, 'nombre_comercial' => 'Botica ' . $slug, 'razon_social' => 'Botica SAC',
            'ruc' => '20999000001', 'accent_color' => '#0f766e', 'login_style' => 'left',
            'login_animation' => 'leaves', 'config_json' => json_encode(['loginGiro' => 'farmacia']),
            'plan_id' => 'ejecutivo', 'business_type' => 'farmacia', 'is_active' => true,
        ]);
    }

    private function logoDataUri(): string
    {
        return 'data:image/png;base64,' . self::PNG_B64;
    }

    public function test_json_por_omision_conserva_las_imagenes_y_anade_urls(): void
    {
        $logo = $this->logoDataUri();
        $this->empresa('lima', ['logo_data' => $logo, 'login_bg_image' => 'data:image/jpeg;base64,/9j/4AAQ']);
        $v = substr(hash('sha256', $logo), 0, 16);

        $r = $this->withHeaders(['X-Tenant-Slug' => 'lima'])->get('/api/public/company');

        $r->assertStatus(200)
          ->assertJsonPath('logoData', $logo)
          ->assertJsonPath('loginBgImage', 'data:image/jpeg;base64,/9j/4AAQ')
          ->assertJsonPath('logoUrl', '/public/company/logo?v=' . $v)
          ->assertJsonPath('loginGiro', 'farmacia');
        $this->assertStringStartsWith('/public/company/login-bg?v=', $r->json('loginBgUrl'));
        $this->assertNotEmpty($r->headers->get('ETag'));
    }

    public function test_sin_imagenes_omite_los_base64_y_deja_las_urls(): void
    {
        $this->empresa('lima', ['logo_data' => $this->logoDataUri()]);

        $r = $this->withHeaders(['X-Tenant-Slug' => 'lima'])->get('/api/public/company?sin_imagenes=1');

        $r->assertStatus(200);
        $json = $r->json();
        $this->assertArrayNotHasKey('logoData', $json);
        $this->assertArrayNotHasKey('loginBgImage', $json);
        $this->assertStringStartsWith('/public/company/logo?v=', $json['logoUrl']);
        $this->assertNull($json['loginBgUrl']);
        $this->assertLessThan(600, strlen($r->getContent()));
    }

    public function test_etag_del_json_responde_304(): void
    {
        $this->empresa('lima');
        $etag = $this->withHeaders(['X-Tenant-Slug' => 'lima'])->get('/api/public/company?sin_imagenes=1')->headers->get('ETag');

        $this->withHeaders(['X-Tenant-Slug' => 'lima', 'If-None-Match' => $etag])
            ->get('/api/public/company?sin_imagenes=1')
            ->assertStatus(304);
    }

    public function test_logo_binario_con_tipo_etag_y_cache_larga_si_la_version_es_la_vigente(): void
    {
        $logo = $this->logoDataUri();
        $this->empresa('lima', ['logo_data' => $logo]);
        $v = substr(hash('sha256', $logo), 0, 16);

        $r = $this->withHeaders(['X-Tenant-Slug' => 'lima'])->get('/api/public/company/logo?v=' . $v);
        $r->assertStatus(200);
        $this->assertSame('image/png', $r->headers->get('Content-Type'));
        $this->assertSame(base64_decode(self::PNG_B64), $r->getContent());
        $this->assertStringContainsString('immutable', $r->headers->get('Cache-Control'));
        $this->assertStringContainsString('max-age=31536000', $r->headers->get('Cache-Control'));
        $this->assertSame('nosniff', $r->headers->get('X-Content-Type-Options'));

        // Versión vieja o sin versión: se sirve, pero con caché corta.
        $vieja = $this->withHeaders(['X-Tenant-Slug' => 'lima'])->get('/api/public/company/logo?v=0000000000000000');
        $vieja->assertStatus(200);
        $this->assertStringNotContainsString('immutable', $vieja->headers->get('Cache-Control'));

        // Revalidación.
        $this->withHeaders(['X-Tenant-Slug' => 'lima', 'If-None-Match' => $r->headers->get('ETag')])
            ->get('/api/public/company/logo?v=' . $v)
            ->assertStatus(304);
    }

    public function test_fondo_en_base64_pelado_se_olfatea(): void
    {
        $this->empresa('lima', ['login_bg_image' => self::PNG_B64]);

        $r = $this->withHeaders(['X-Tenant-Slug' => 'lima'])->get('/api/public/company/login-bg');
        $r->assertStatus(200);
        $this->assertSame('image/png', $r->headers->get('Content-Type'));
    }

    public function test_svg_sale_con_csp_sandbox(): void
    {
        $svg = '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>';
        $this->empresa('lima', ['logo_data' => 'data:image/svg+xml;base64,' . base64_encode($svg)]);

        $r = $this->withHeaders(['X-Tenant-Slug' => 'lima'])->get('/api/public/company/logo');
        $r->assertStatus(200);
        $this->assertSame('image/svg+xml', $r->headers->get('Content-Type'));
        $this->assertStringContainsString('sandbox', $r->headers->get('Content-Security-Policy'));
    }

    public function test_url_externa_redirige(): void
    {
        $this->empresa('lima', ['logo_data' => 'https://garage.example/logo.png']);
        $this->withHeaders(['X-Tenant-Slug' => 'lima'])->get('/api/public/company/logo')
            ->assertStatus(302)->assertHeader('Location', 'https://garage.example/logo.png');
    }

    public function test_sin_imagen_o_sin_empresa_da_404(): void
    {
        $this->empresa('lima');
        $this->withHeaders(['X-Tenant-Slug' => 'lima'])->get('/api/public/company/logo')->assertStatus(404);
        $this->withHeaders(['X-Tenant-Slug' => 'nadie'])->get('/api/public/company/logo')->assertStatus(404);
        $this->withHeaders(['X-Tenant-Slug' => 'nadie'])->get('/api/public/company')->assertStatus(404);
    }

    public function test_cada_empresa_recibe_su_logo_y_slug_en_la_url_no_cuenta(): void
    {
        $logoA = 'data:image/png;base64,' . self::PNG_B64;
        $logoB = 'data:image/gif;base64,' . base64_encode("GIF89a\x01\x00\x01\x00\x00\x00\x00;");
        $this->empresa('botica-a', ['logo_data' => $logoA]);
        $this->empresa('botica-b', ['logo_data' => $logoB]);

        $this->assertSame('image/png', $this->withHeaders(['X-Tenant-Slug' => 'botica-a'])->get('/api/public/company/logo')->headers->get('Content-Type'));
        $this->assertSame('image/gif', $this->withHeaders(['X-Tenant-Slug' => 'botica-b'])->get('/api/public/company/logo')->headers->get('Content-Type'));
        // ?slug= sigue retirado (M-09): sin cabecera ni dominio, no hay empresa.
        // (withHeaders se acumula entre peticiones de la misma prueba.)
        $this->flushHeaders();
        $this->get('/api/public/company/logo?slug=botica-b')->assertStatus(404);
    }

    public function test_empresa_inactiva_no_se_sirve(): void
    {
        $this->empresa('cerrada', ['logo_data' => $this->logoDataUri(), 'is_active' => false]);
        $this->withHeaders(['X-Tenant-Slug' => 'cerrada'])->get('/api/public/company/logo')->assertStatus(404);
    }
}
