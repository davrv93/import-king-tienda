<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * Credenciales del API GRE (Guía de Remisión Electrónica) por empresa.
 *
 * SUNAT migró las guías al API REST (api-cpe/api-seguridad) con OAuth propio:
 * cada RUC registra en su portal SOL un client_id + client_secret exclusivos
 * de GRE, DISTINTOS del usuario SOL de facturas. Sin ellos el token devuelve
 * «Cliente No autorizado». El secreto se guarda cifrado con el mismo mecanismo
 * que el resto de secretos SUNAT: `Crypt::encryptString`, es decir APP_KEY.
 * (No SUNAT_MASTER_KEY, pese a lo que decia aqui antes: esa variable es una
 * contrasena de puerta que se compara, no una clave de cifrado.)
 */
class AddGreCredentialsToCompanies extends Migration
{
    public function up()
    {
        if (! Schema::hasTable('companies')) return;
        Schema::table('companies', function (Blueprint $t) {
            if (! Schema::hasColumn('companies', 'sunat_gre_client_id'))      $t->string('sunat_gre_client_id', 120)->nullable();
            if (! Schema::hasColumn('companies', 'sunat_gre_client_secret_enc')) $t->text('sunat_gre_client_secret_enc')->nullable();
        });
    }

    public function down()
    {
        if (! Schema::hasTable('companies')) return;
        Schema::table('companies', function (Blueprint $t) {
            foreach (['sunat_gre_client_id', 'sunat_gre_client_secret_enc'] as $c) {
                if (Schema::hasColumn('companies', $c)) $t->dropColumn($c);
            }
        });
    }
}
