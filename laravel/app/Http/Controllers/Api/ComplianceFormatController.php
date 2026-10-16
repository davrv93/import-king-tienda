<?php
namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Support\AislamientoEmpresa;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

class ComplianceFormatController extends Controller
{
    /** Plantillas fijas del código: no son datos de ninguna empresa. */
    public function index()
    {
        return response()->json($this->templates());
    }

    /**
     * Fuga entre empresas (auditoría 26-09-2026): listaba los 100 últimos
     * registros de TODA la base. `compliance_records` nació sin dueño; la
     * migración 2026_09_26_000200 le añade `company_id`. Con la columna, cada
     * empresa ve lo suyo (y las filas NULL heredadas sólo en una base de una
     * empresa). Sin la columna aún (migración pendiente), la tabla no tiene
     * dueño: se sirve sólo en una base de una empresa.
     */
    public function records()
    {
        $q = DB::table('compliance_records');
        $q = Schema::hasColumn('compliance_records', 'company_id')
            ? AislamientoEmpresa::propiasOLegado($q, 'compliance_records')
            : AislamientoEmpresa::sinDueno($q);
        return response()->json($q->orderBy('created_at', 'desc')->limit(100)->get());
    }

    public function store(Request $request)
    {
        $data = array(
            'template_id' => $request->input('template_id'),
            'template_code' => $request->input('template_code'),
            'template_title' => $request->input('template_title'),
            'date' => $request->input('date'),
            'area' => $request->input('area'),
            'responsible' => $request->input('responsible'),
            'supervisor' => $request->input('supervisor'),
            'status' => $request->input('status', 'draft'),
            'score' => (int) $request->input('score', 0),
            'payload' => json_encode($request->input('payload', array())),
            'notes' => $request->input('notes'),
            'created_at' => now(),
            'updated_at' => now(),
        );
        if (Schema::hasColumn('compliance_records', 'company_id')) {
            $tid = AislamientoEmpresa::tenantId();
            if ($tid === null) return response()->json(['message' => 'No se pudo detectar la empresa activa.'], 422);
            $data['company_id'] = $tid;
        }
        $id = DB::table('compliance_records')->insertGetId($data);
        return response()->json(DB::table('compliance_records')->where('id', $id)->first(), 201);
    }

    private function templates()
    {
        return array(
            array('id' => 'limpieza_diaria', 'code' => 'BPOF-LIM-01', 'title' => 'Formato de limpieza y desinfección diaria', 'frequency' => 'Diario'),
            array('id' => 'temperatura_humedad', 'code' => 'BPA-AMB-02', 'title' => 'Registro de temperatura y humedad', 'frequency' => 'Dos veces al día'),
            array('id' => 'recepcion_productos', 'code' => 'BPA-REC-03', 'title' => 'Checklist de recepción de productos farmacéuticos', 'frequency' => 'Por compra/ingreso'),
            array('id' => 'control_vencidos_fefo', 'code' => 'BPA-FEFO-04', 'title' => 'Control de vencidos, próximos a vencer y FEFO', 'frequency' => 'Semanal / mensual'),
            array('id' => 'alerta_digemid_inmovilizacion', 'code' => 'DIG-ALT-05', 'title' => 'Acta interna de alerta DIGEMID / inmovilización de lote', 'frequency' => 'Por alerta'),
            array('id' => 'dispensacion_receta', 'code' => 'BPD-RX-06', 'title' => 'Checklist de dispensación con receta / controlados', 'frequency' => 'Por atención'),
            array('id' => 'residuos_segregacion', 'code' => 'SAN-RES-07', 'title' => 'Registro de manejo de residuos y segregación', 'frequency' => 'Diario / semanal'),
            array('id' => 'autoverificacion_mensual', 'code' => 'BPOF-AUTO-08', 'title' => 'Autoinspección mensual de oficina farmacéutica', 'frequency' => 'Mensual'),
        );
    }
}
