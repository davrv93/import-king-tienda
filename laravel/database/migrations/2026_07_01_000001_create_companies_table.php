<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

class CreateCompaniesTable extends Migration
{
    public function up()
    {
        if (Schema::hasTable('companies')) return;

        Schema::create('companies', function (Blueprint $table) {
            $table->bigIncrements('id');

            // ── Identificación ───────────────────────────────────────────────
            $table->string('slug')->unique();          // subdominio: "pjg", "capital"
            $table->string('nombre_comercial');        // CAPITAL INVERSIONES LIMA
            $table->string('razon_social');            // CAPITAL INVERSIONES LIMA S.A.C.
            $table->string('ruc', 11)->unique();

            // ── Dominio alias propio (opcional) ──────────────────────────────
            $table->string('domain_alias')->nullable()->unique(); // botica.cliente.pe

            // ── Contacto ─────────────────────────────────────────────────────
            $table->string('telefono')->nullable();
            $table->string('email')->nullable();
            $table->string('web')->nullable();
            $table->string('direccion')->nullable();
            $table->string('ubigeo', 6)->nullable();
            $table->string('distrito')->nullable();
            $table->string('provincia')->nullable();
            $table->string('departamento')->default('Lima');

            // ── DIGEMID ──────────────────────────────────────────────────────
            $table->string('qf_responsable')->nullable();
            $table->string('cmp_qf')->nullable();
            $table->string('nro_autorizacion')->nullable();

            // ── SUNAT ────────────────────────────────────────────────────────
            $table->string('sunat_mode')->default('beta');          // beta | production
            $table->string('sunat_sol_user')->nullable();
            $table->text('sunat_sol_password_enc')->nullable();     // cifrada con APP_KEY (Crypt::), no con SUNAT_MASTER_KEY
            $table->string('sunat_cert_path')->nullable();          // ruta al .pfx dentro del contenedor
            $table->text('sunat_cert_password_enc')->nullable();    // cifrada
            $table->string('serie_boleta')->default('B001');
            $table->string('serie_factura')->default('F001');
            $table->string('serie_nota_venta')->default('NV01');
            $table->string('serie_nc')->default('BC01');
            $table->string('serie_nd')->default('BD01');
            $table->string('serie_guia_remision')->default('T001');

            // ── Branding ─────────────────────────────────────────────────────
            $table->text('logo_data')->nullable();                  // base64 del logo
            $table->string('accent_color', 7)->default('#1e3a5f'); // color del login

            // ── Config extra ─────────────────────────────────────────────────
            $table->jsonb('config_json')->nullable();               // config extra flexible

            // ── Estado ───────────────────────────────────────────────────────
            $table->boolean('is_active')->default(true);
            $table->timestamps();
        });

        // Insertar la compañía PJG como la primera (id=1)
        \Illuminate\Support\Facades\DB::table('companies')->insertOrIgnore([
            'id'              => 1,
            'slug'            => 'pjg',
            'nombre_comercial'=> 'CAPITAL INVERSIONES LIMA',
            'razon_social'    => 'CAPITAL INVERSIONES LIMA S.A.C.',
            'ruc'             => '20612655392',
            'direccion'       => 'OTR. MATAZANGO MZA. E LOTE. 14 INT. 1 OTR. VIA DE EVITAMIENTO',
            'ubigeo'          => '150114',
            'distrito'        => 'LA MOLINA',
            'provincia'       => 'LIMA',
            'departamento'    => 'LIMA',
            'telefono'        => '01-000-0000',
            'email'           => 'ventas@pjgsystem.pe',
            'web'             => 'www.pjgsystem.pe',
            'sunat_mode'      => env('SUNAT_MODE', 'beta'),
            'sunat_sol_user'  => env('SUNAT_SOL_USER', ''),
            'serie_boleta'    => 'B001',
            'serie_factura'   => 'F001',
            'serie_nota_venta'=> 'NV01',
            'serie_nc'        => 'BC01',
            'serie_nd'        => 'BD01',
            'serie_guia_remision' => 'T001',
            'is_active'       => true,
            'created_at'      => now(),
            'updated_at'      => now(),
        ]);
    }

    public function down()
    {
        Schema::dropIfExists('companies');
    }
}
