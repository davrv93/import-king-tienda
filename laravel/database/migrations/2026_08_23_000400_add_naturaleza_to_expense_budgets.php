<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;
use Illuminate\Support\Facades\DB;

/**
 * Separa el costo de ventas del gasto operativo.
 *
 * `tipo` ya existía y responde otra pregunta: si el gasto varía con las ventas
 * (fijo | variable). Es un eje distinto: la materia prima es variable Y costo de
 * ventas; una comisión es variable Y gasto operativo. Sin este segundo eje no se
 * puede partir la utilidad en bruta y neta, que es justo lo que pide el negocio.
 */
return new class extends Migration
{
    public function up()
    {
        if (! Schema::hasTable('expense_budgets')) return;

        Schema::table('expense_budgets', function (Blueprint $table) {
            if (! Schema::hasColumn('expense_budgets', 'naturaleza')) {
                $table->string('naturaleza', 20)->nullable()->after('tipo');
            }
        });

        // Backfill por heurística sobre el nombre de la línea. Deliberadamente
        // conservador: solo clasifica lo inequívoco y deja el resto en null, que
        // la vista muestra como «sin clasificar». Adivinar de más produciría una
        // utilidad bruta que parece un dato y es una suposición.
        //
        // Casos que NO se clasifican solos, y con razón: «Materiales y
        // Suministros» puede ser materia prima o insumos de oficina, y «Logística
        // y Transporte» es costo de ventas si es flete de compra pero operativo si
        // es el reparto al cliente. En producción esa primera línea vale S/ 5.500:
        // clasificarla mal movería la utilidad bruta en esa cifra sin que se note.
        // Esas las decide quien conoce el negocio, desde el aviso de la vista.
        $costoVenta = ['materia prima', 'mercaderia', 'mercadería', 'insumo',
                       'compra de producto', 'compras de producto', 'empaque',
                       'envase', 'flete de compra', 'importacion', 'importación'];

        foreach ($costoVenta as $patron) {
            DB::table('expense_budgets')
                ->whereNull('naturaleza')
                ->whereRaw('lower(linea) like ?', ['%' . $patron . '%'])
                ->update(['naturaleza' => 'costo_venta']);
        }

        $operativo = ['alquiler', 'planilla', 'sueldo', 'salario', 'nomina', 'nómina',
                      'remuneracion', 'remuneración', 'personal',
                      'luz', 'agua', 'internet', 'telefon', 'teléfon', 'movilidad',
                      'servicios publicos', 'servicios públicos', 'servicio publico',
                      'servicio público', 'utiles', 'útiles', 'publicidad', 'marketing',
                      'contador', 'contabilidad', 'mantenimiento', 'reparacion',
                      'reparación', 'seguro', 'impuesto', 'tributo', 'financier',
                      'bancari', 'comision', 'comisión', 'limpieza', 'vigilancia',
                      'seguridad', 'software', 'tecnolog', 'licencia', 'capacitacion',
                      'capacitación'];

        foreach ($operativo as $patron) {
            DB::table('expense_budgets')
                ->whereNull('naturaleza')
                ->whereRaw('lower(linea) like ?', ['%' . $patron . '%'])
                ->update(['naturaleza' => 'gasto_operativo']);
        }
    }

    public function down()
    {
        if (Schema::hasTable('expense_budgets') && Schema::hasColumn('expense_budgets', 'naturaleza')) {
            Schema::table('expense_budgets', function (Blueprint $table) {
                $table->dropColumn('naturaleza');
            });
        }
    }
};
