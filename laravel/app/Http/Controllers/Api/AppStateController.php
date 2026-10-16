<?php
namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Support\MarcaEmpresa;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Estado de interfaz por USUARIO (`app_state`: user_id + state_key). No se
 * scopa por empresa ni por sucursal: la clave la elige el frontend.
 *
 * Cambios del plan de rendimiento (10-10-2026, tareas 2.3 y 2.4):
 *
 *  · `leerVarias()` devuelve varias claves en UNA consulta con el mismo formato
 *    que `show()`. La usa GET /bootstrap para que el arranque no haga un GET
 *    por clave (~10 de los ~17 GET de estado antes de pintar).
 *
 *  · `update()` guarda el valor TAL CUAL lo mandó el cliente (cuerpo crudo),
 *    no `$request->input()`. Los middlewares globales TrimStrings y
 *    ConvertEmptyStringsToNull reescribían el valor —'' pasaba a null, los
 *    textos se recortaban— y lo guardado ya no era lo enviado. Con
 *    `eule_companies_v1` eso hacía que el valor leído al arrancar NUNCA fuera
 *    igual al que trae GET /companies (que devuelve '' en una docena de campos)
 *    y `usePersistentState` lo volvía a subir: un PUT de 137 kB en CADA carga.
 *    Además se decodifica como objetos, para que `{}` no vuelva como `[]`.
 *
 *  · `eule_companies_v1` es una copia de GET /companies: se guarda y se lee SIN
 *    el base64 del logo/fondo (queda `logoUrl` / `loginBgUrl`), igual que la
 *    respuesta de /companies. `?with_logo=1` en la lectura lo deja como esté
 *    guardado (filas antiguas).
 */
class AppStateController extends Controller
{
    /** Claves cuyo valor es una lista de empresas con forma de GET /companies. */
    public const CLAVES_EMPRESAS = ['eule_companies_v1'];

    public function show(Request $request, $key)
    {
        $key = $this->normalizeKey($key);
        $row = DB::table('app_state')
            ->where('user_id', $this->userId($request))
            ->where('state_key', $key)
            ->first();

        return response()->json($this->formato($key, $row, MarcaEmpresa::conLogo($request)));
    }

    /**
     * Varias claves de una vez, con el formato exacto de `show()` por clave:
     * `['clave' => ['key' => …, 'value' => …, 'persisted' => bool], …]`.
     * Las claves inválidas se omiten (show() respondería 422 por cada una).
     *
     * @param  list<string>  $claves
     * @return array<string, array{key:string, value:mixed, persisted:bool}>
     */
    public function leerVarias(Request $request, array $claves, bool $conLogo = false): array
    {
        $validas = [];
        foreach ($claves as $clave) {
            $n = $this->claveValida($clave);
            if ($n !== null) {
                $validas[$n] = true;
            }
        }
        if ($validas === []) {
            return [];
        }

        $filas = DB::table('app_state')
            ->where('user_id', $this->userId($request))
            ->whereIn('state_key', array_keys($validas))
            ->get()
            ->keyBy('state_key');

        $out = [];
        foreach (array_keys($validas) as $clave) {
            $out[$clave] = $this->formato($clave, $filas->get($clave), $conLogo);
        }

        return $out;
    }

    public function update(Request $request, $key)
    {
        $key = $this->normalizeKey($key);
        $value = $this->valorCrudo($request);
        if (in_array($key, self::CLAVES_EMPRESAS, true)) {
            $value = $this->empresasSinImagenes($value);
        }
        $now = now();

        DB::table('app_state')->updateOrInsert(
            ['user_id' => $this->userId($request), 'state_key' => $key],
            ['state_value' => json_encode($value, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES), 'updated_at' => $now, 'created_at' => $now]
        );

        return response()->json([
            'key' => $key,
            'value' => $value,
            'persisted' => true,
        ]);
    }

    public function index(Request $request)
    {
        $rows = DB::table('app_state')
            ->where('user_id', $this->userId($request))
            ->orderBy('state_key')
            ->get();

        $out = [];
        foreach ($rows as $row) {
            $out[$row->state_key] = $this->decodeValue($row->state_value);
        }
        return response()->json($out);
    }

    /** Respuesta de una clave: la de siempre de show(). */
    private function formato(string $key, $row, bool $conLogo): array
    {
        $value = $row ? $this->decodeValue($row->state_value) : null;
        if (! $conLogo && in_array($key, self::CLAVES_EMPRESAS, true)) {
            $value = $this->empresasSinImagenes($value);
        }

        return [
            'key' => $key,
            'value' => $value,
            'persisted' => (bool) $row,
        ];
    }

    /**
     * `value` del cuerpo JSON sin pasar por TrimStrings/ConvertEmptyStringsToNull.
     * Si el cuerpo no es JSON (formulario), se cae al input de siempre.
     */
    private function valorCrudo(Request $request)
    {
        $crudo = (string) $request->getContent();
        if ($crudo !== '') {
            $cuerpo = json_decode($crudo, false);
            if (json_last_error() === JSON_ERROR_NONE && $cuerpo instanceof \stdClass) {
                return property_exists($cuerpo, 'value') ? $cuerpo->value : null;
            }
        }

        return $request->input('value');
    }

    /** Lista de empresas (o una sola) sin base64; cualquier otra cosa, intacta. */
    private function empresasSinImagenes($value)
    {
        if (is_array($value)) {
            return array_map(
                fn ($e) => (is_array($e) || is_object($e)) ? MarcaEmpresa::sinImagenes($e) : $e,
                $value
            );
        }
        if (is_object($value)) {
            return MarcaEmpresa::sinImagenes($value);
        }

        return $value;
    }

    private function claveValida($key): ?string
    {
        $key = preg_replace('/[^A-Za-z0-9_.:-]/', '', (string) $key);

        return ($key === '' || strlen($key) > 120) ? null : $key;
    }

    private function normalizeKey($key)
    {
        $key = $this->claveValida($key);
        if ($key === null) {
            abort(422, 'Clave de estado inválida.');
        }
        return $key;
    }

    /** Como objetos: `{}` guardado vuelve como `{}`, no como `[]`. */
    private function decodeValue($raw)
    {
        if ($raw === null) return null;
        $decoded = json_decode($raw, false);
        return json_last_error() === JSON_ERROR_NONE ? $decoded : null;
    }

    private function userId(Request $request)
    {
        $user = $request->user();
        if (! $user) abort(401, 'Usuario requerido.');
        return $user->id;
    }
}
