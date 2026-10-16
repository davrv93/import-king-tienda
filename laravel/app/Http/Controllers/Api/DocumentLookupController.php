<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Log;

/**
 * Consulta de documentos (RUC de SUNAT / DNI de RENIEC) vía Decolecta.
 *
 * Se usa para autocompletar datos en la búsqueda de clientes del POS y en el
 * CRUD de clientes. Va bajo middleware ['oauth','tenant']: solo usuarios
 * autenticados de una empresa pueden consultar (protege la cuota de la API).
 *
 * La API key se lee de env('DECOLECTA_API_KEY') (mismo patrón que GEMINI_API_KEY);
 * si falta, degrada con 502 sin exponer el secreto.
 */
class DocumentLookupController extends Controller
{
    private const BASE = 'https://api.decolecta.com/v1';

    /** GET /api/lookup/ruc/{ruc} — consulta SUNAT. */
    public function ruc(string $ruc)
    {
        $ruc = preg_replace('/\D+/', '', (string) $ruc);
        if (strlen($ruc) !== 11) {
            return response()->json(['ok' => false, 'error' => 'El RUC debe tener 11 dígitos.'], 422);
        }

        $data = $this->call('/sunat/ruc', ['numero' => $ruc]);
        if ($data === null) {
            // Decolecta caído/sin key: degradar a nuestra base de clientes y,
            // si tampoco está, invitar al registro manual (no bloquear la venta).
            $local = $this->localFallback($ruc, 'ruc');
            return $local !== null ? response()->json($local) : $this->manualFallback($ruc);
        }
        if (!empty($data['__notfound'])) {
            return response()->json(['ok' => false, 'error' => 'RUC no encontrado en SUNAT.'], 404);
        }

        $direccion = trim((string) ($data['direccion'] ?? ''));
        $geo = array_values(array_filter([
            $data['distrito'] ?? null,
            $data['provincia'] ?? null,
            $data['departamento'] ?? null,
        ], fn ($v) => is_string($v) && trim($v) !== '' && trim($v) !== '-'));
        $address = trim($direccion . (count($geo) ? ' - ' . implode(', ', array_unique($geo)) : ''));
        $razon = trim((string) ($data['razon_social'] ?? ''));

        return response()->json([
            'ok'                => true,
            'document_type'     => 'ruc',
            'customer_document' => $ruc,
            'customer_name'     => $razon,
            'razon_social'      => $razon,
            'address'           => $address !== '' ? $address : null,
            'estado'            => $data['estado'] ?? null,
            'condicion'         => $data['condicion'] ?? null,
            'district'          => $data['distrito'] ?? null,
            'province'          => $data['provincia'] ?? null,
            'department'        => $data['departamento'] ?? null,
            'ubigeo'            => $data['ubigeo'] ?? null,
        ]);
    }

    /** GET /api/lookup/dni/{dni} — consulta RENIEC. */
    public function dni(string $dni)
    {
        $dni = preg_replace('/\D+/', '', (string) $dni);
        if (strlen($dni) !== 8) {
            return response()->json(['ok' => false, 'error' => 'El DNI debe tener 8 dígitos.'], 422);
        }

        $data = $this->call('/reniec/dni', ['numero' => $dni]);
        if ($data === null) {
            $local = $this->localFallback($dni, 'dni');
            return $local !== null ? response()->json($local) : $this->manualFallback($dni);
        }
        if (!empty($data['__notfound'])) {
            return response()->json(['ok' => false, 'error' => 'DNI no encontrado en RENIEC.'], 404);
        }

        $firstName = trim((string) ($data['first_name'] ?? ''));
        $lastName  = trim(trim((string) ($data['first_last_name'] ?? '')) . ' ' . trim((string) ($data['second_last_name'] ?? '')));
        $natural   = trim($firstName . ' ' . $lastName);

        return response()->json([
            'ok'                => true,
            'document_type'     => 'dni',
            'customer_document' => $dni,
            'customer_name'     => $natural !== '' ? $natural : trim((string) ($data['full_name'] ?? '')),
            'first_name'        => $firstName,
            'last_name'         => $lastName,
            'full_name'         => $data['full_name'] ?? null,
            'address'           => null,
        ]);
    }

    /**
     * Llama a Decolecta. Retorna:
     *  - array de datos si HTTP 200,
     *  - ['__notfound' => true] si 400/404/422 (documento no hallado),
     *  - null si el servicio falla o no está configurado (error upstream).
     */
    private function call(string $path, array $query): ?array
    {
        // Flag de habilitación (BD, sin tocar env): decolecta.enabled = '0' apaga
        // la consulta en línea y el flujo degrada al fallback local/manual.
        if (\App\Support\GlobalSetting::get('decolecta.enabled', '1') === '0') {
            Log::info('Decolecta deshabilitado por flag decolecta.enabled=0');
            return null;
        }
        // Setting global (UI) primero; env como respaldo.
        $key = (string) (\App\Support\GlobalSetting::get('decolecta.api_key') ?: env('DECOLECTA_API_KEY', ''));
        if ($key === '') {
            Log::warning('Decolecta: API key ausente (system_settings/env)');
            return null;
        }

        try {
            $r = Http::timeout(12)
                ->withToken($key)
                ->acceptJson()
                ->get(self::BASE . $path, $query);

            if ($r->successful()) {
                $json = $r->json();
                return is_array($json) ? $json : null;
            }
            if (in_array($r->status(), [400, 404, 422], true)) {
                return ['__notfound' => true];
            }
            Log::warning('Decolecta upstream error', ['status' => $r->status(), 'path' => $path]);
            return null;
        } catch (\Throwable $e) {
            Log::warning('Decolecta exception: ' . $e->getMessage());
            return null;
        }
    }

    private function upstreamError()
    {
        return response()->json([
            'ok'    => false,
            'error' => 'No se pudo consultar el servicio de RUC/DNI en este momento.',
        ], 502);
    }

    /**
     * Plan B cuando el servicio en línea no responde: buscar el documento en
     * NUESTRA base de clientes (scoped a la empresa; DB::table no pasa por el
     * scope de Eloquent, así que el company_id se filtra a mano).
     * Devuelve el mismo shape que la consulta en línea, o null si no está.
     */
    private function localFallback(string $doc, string $type): ?array
    {
        try {
            if (! \Illuminate\Support\Facades\Schema::hasTable('customers')) {
                return null;
            }
            $q = \Illuminate\Support\Facades\DB::table('customers')
                ->whereRaw("regexp_replace(coalesce(customer_document, ''), '\D', '', 'g') = ?", [$doc]);
            $tenant = app()->bound('tenant') ? app('tenant') : null;
            if ($tenant && isset($tenant->id)) {
                $q->where('company_id', $tenant->id);
            }
            $c = $q->orderByDesc('id')->first();
            if (! $c || trim((string) $c->customer_name) === '') {
                return null;
            }
            Log::info('Lookup: servicio caído, resuelto desde la base local de clientes', [
                'type' => $type, 'doc' => substr($doc, 0, 3) . '*****',
            ]);
            $name = trim((string) $c->customer_name);

            return [
                'ok'                => true,
                'source'            => 'local',
                'document_type'     => $type,
                'customer_document' => $doc,
                'customer_name'     => $name,
                'razon_social'      => $type === 'ruc' ? $name : null,
                'first_name'        => $name,
                'last_name'         => '',
                'full_name'         => $name,
                'address'           => ($c->address ?? null) ?: null,
                'warning'           => 'Consulta en línea no disponible: datos tomados de tu base de clientes.',
            ];
        } catch (\Throwable $e) {
            Log::warning('Lookup fallback local falló: ' . $e->getMessage());

            return null;
        }
    }

    /** 200 con ok:false + manual:true — el POS/CRUD ofrece registrarlo a mano. */
    private function manualFallback(string $doc)
    {
        return response()->json([
            'ok'     => false,
            'manual' => true,
            'error'  => 'El servicio de consulta no responde y el documento no está en tu base de clientes. Regístralo manualmente.',
        ]);
    }
}
