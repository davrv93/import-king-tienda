<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * Campos de transporte de la Guía de Remisión Electrónica (GRE, tipo 09).
 *
 * SUNAT exige, según la modalidad: motivo y modalidad de traslado, fecha,
 * peso y bultos, puntos de partida y llegada (ubigeo + dirección), y — según
 * sea transporte público o privado — los datos del transportista o del
 * conductor y el vehículo. El flujo GRE es ASÍNCRONO: el envío devuelve un
 * ticket y el CDR se consulta después; por eso `gre_ticket`.
 */
class AddTransportFieldsToSaleDeliveriesAdvanced extends Migration
{
    public function up()
    {
        if (! Schema::hasTable('sale_deliveries_advanced')) return;

        Schema::table('sale_deliveries_advanced', function (Blueprint $t) {
            $add = function (string $col, callable $def) use ($t) {
                if (! Schema::hasColumn('sale_deliveries_advanced', $col)) $def($t);
            };
            // Traslado
            $add('motivo_traslado',      fn ($t) => $t->string('motivo_traslado', 2)->nullable());       // catálogo 20 SUNAT
            $add('descripcion_motivo',   fn ($t) => $t->string('descripcion_motivo', 200)->nullable());  // requerido si motivo=13
            $add('modalidad_traslado',   fn ($t) => $t->string('modalidad_traslado', 2)->nullable());    // 01 público · 02 privado
            $add('fecha_traslado',       fn ($t) => $t->date('fecha_traslado')->nullable());
            $add('peso_total',           fn ($t) => $t->decimal('peso_total', 12, 3)->nullable());
            $add('unidad_peso',          fn ($t) => $t->string('unidad_peso', 5)->default('KGM'));
            $add('num_bultos',           fn ($t) => $t->unsignedInteger('num_bultos')->nullable());
            // Puntos
            $add('partida_ubigeo',       fn ($t) => $t->string('partida_ubigeo', 6)->nullable());
            $add('partida_direccion',    fn ($t) => $t->string('partida_direccion', 255)->nullable());
            $add('llegada_ubigeo',       fn ($t) => $t->string('llegada_ubigeo', 6)->nullable());
            $add('llegada_direccion',    fn ($t) => $t->string('llegada_direccion', 255)->nullable());
            // Transportista (transporte público, modalidad 01)
            $add('transportista_tipo_doc',     fn ($t) => $t->string('transportista_tipo_doc', 1)->nullable());
            $add('transportista_num_doc',      fn ($t) => $t->string('transportista_num_doc', 15)->nullable());
            $add('transportista_razon_social', fn ($t) => $t->string('transportista_razon_social', 255)->nullable());
            $add('transportista_mtc',          fn ($t) => $t->string('transportista_mtc', 20)->nullable());
            // Conductor + vehículo (transporte privado, modalidad 02)
            $add('conductor_tipo_doc',   fn ($t) => $t->string('conductor_tipo_doc', 1)->nullable());
            $add('conductor_num_doc',    fn ($t) => $t->string('conductor_num_doc', 15)->nullable());
            $add('conductor_nombres',    fn ($t) => $t->string('conductor_nombres', 120)->nullable());
            $add('conductor_apellidos',  fn ($t) => $t->string('conductor_apellidos', 120)->nullable());
            $add('conductor_licencia',   fn ($t) => $t->string('conductor_licencia', 20)->nullable());
            $add('vehiculo_placa',       fn ($t) => $t->string('vehiculo_placa', 10)->nullable());
            // Referencias y flujo GRE asíncrono
            $add('orden_pedido',         fn ($t) => $t->string('orden_pedido', 30)->nullable());
            $add('doc_relacionado_tipo', fn ($t) => $t->string('doc_relacionado_tipo', 2)->nullable());
            $add('doc_relacionado_num',  fn ($t) => $t->string('doc_relacionado_num', 30)->nullable());
            $add('gre_ticket',           fn ($t) => $t->string('gre_ticket', 60)->nullable());
            $add('xml_path',             fn ($t) => $t->string('xml_path', 255)->nullable());
            $add('cdr_zip_path',         fn ($t) => $t->string('cdr_zip_path', 255)->nullable());
            $add('observaciones',        fn ($t) => $t->string('observaciones', 250)->nullable());
        });
    }

    public function down()
    {
        if (! Schema::hasTable('sale_deliveries_advanced')) return;
        Schema::table('sale_deliveries_advanced', function (Blueprint $t) {
            foreach ([
                'motivo_traslado','descripcion_motivo','modalidad_traslado','fecha_traslado','peso_total',
                'unidad_peso','num_bultos','partida_ubigeo','partida_direccion','llegada_ubigeo','llegada_direccion',
                'transportista_tipo_doc','transportista_num_doc','transportista_razon_social','transportista_mtc',
                'conductor_tipo_doc','conductor_num_doc','conductor_nombres','conductor_apellidos','conductor_licencia',
                'vehiculo_placa','orden_pedido','doc_relacionado_tipo','doc_relacionado_num','gre_ticket',
                'xml_path','cdr_zip_path','observaciones',
            ] as $c) if (Schema::hasColumn('sale_deliveries_advanced', $c)) $t->dropColumn($c);
        });
    }
}
