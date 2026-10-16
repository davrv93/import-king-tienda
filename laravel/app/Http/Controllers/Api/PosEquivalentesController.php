<?php

namespace App\Http\Controllers\Api;

use Illuminate\Http\Request;
use Illuminate\Support\Str;

/**
 * PosEquivalentesController — «Puntero de Precios» del POS micro
 * (comparador genéricos vs marca).
 *
 * Reusa ÍNTEGRO el motor de la microapp «Equivalencias y Ahorro»
 * (EquivalenciasController: firmas por principio activo vía catálogo DIGEMID
 * + fallback chemical_compound/generic_name, caché de índice por empresa)
 * pero SIN el gate de instalación de microapp: en el pod micro el comparador
 * es parte del producto base del POS y los tenants se crean al vuelo por el
 * provisioner — no hay quién «instale» la app en cada botica. Mismo criterio
 * ya documentado en PosMicroController para /pos/cross-sell.
 *
 * Sigue siendo oauth + tenant-scoped: sin empresa resuelta responde 400 y
 * solo ve el inventario de la propia botica. REGLA DURA: nada inventado —
 * si no se puede determinar el principio activo (DCI), la respuesta es
 * resoluble:false con lista vacía; jamás se adivina una equivalencia.
 */
class PosEquivalentesController extends EquivalenciasController
{
    /** Candado del disparador del aviso de sustituto; ver encolarAvisoSustituto(). */
    private static $encolandoSustituto = false;

    /**
     * Anula el gate de instalación de microapp (403 app_not_installed);
     * el tenant sigue siendo obligatorio: sin empresa resuelta → 400.
     */
    protected function microGuard(string $slug, string $appName)
    {
        if (! $this->companyId()) {
            return response()->json(['message' => 'Empresa no resuelta.'], 400);
        }
        return null;
    }

    /**
     * GET /pos/equivalentes/{id}?limit=8
     *
     * Alternativas con el MISMO principio activo (DCI) + misma concentración
     * y forma farmacéutica, del inventario PROPIO de la botica y con
     * stock > 0, ordenadas por precio ascendente (a igual precio, primero el
     * genérico; luego el de más stock).
     *
     * Respuesta 200:
     *   base         producto consultado (shape present() del motor); si el
     *                producto no participa del índice llega solo {id}.
     *   resoluble    false ⇒ no se pudo determinar el principio activo.
     *   criterio     firma legible «PRINCIPIO · concentración · forma».
     *   alternativas [{ id, name, price, stock, presentation, laboratorio,
     *                   principio, concentracion, forma, es_generico,
     *                   digemid_code, prescription_required, controlled,
     *                   ahorro, ahorro_pct, tipo: 'generico'|'alternativa' }]
     *                ahorro > 0 = más barata que el producto consultado.
     */
    public function pointer(Request $request, $id)
    {
        $request->merge([
            'product_id' => (int) $id,
            'limit'      => min(20, max(1, (int) $request->input('limit', 8))),
        ]);

        $resp = $this->suggest($request);
        if ($resp->getStatusCode() !== 200) {
            return $resp; // 400 sin tenant, 422 product_id inválido, …
        }

        $d = $resp->getData(true);

        // «sustitutos» ya sale del motor filtrado a stock > 0 y ordenado por
        // precio asc (desempate: genérico primero, luego más stock).
        //
        // tipo: 'generico' si el flag es_generico del catálogo DIGEMID lo dice
        // O si el producto se vende bajo su propio DCI (nombre comercial que
        // EMPIEZA por el principio activo: "PARACETAMOL 500 MG…"). Esa es la
        // convención real del mercado — el flag del catálogo OPM viene muy
        // ralo (≈82/18k) y solo con él casi ningún genérico se marcaría.
        // `es_generico` se conserva como el dato CRUDO del catálogo.
        $alternativas = array_map(function (array $p) {
            $p['tipo'] = (! empty($p['es_generico']) || $this->isDciNamed($p))
                ? 'generico' : 'alternativa';
            return $p;
        }, $d['sustitutos'] ?? []);

        // Quiebre CON sustituto en stock: es justo el hecho que dispara el
        // aviso al cliente, y es acá donde el sistema se entera. El POS
        // consulta el puntero cuando el mostrador se queda sin algo, así que
        // este es el momento real; en el flujo de venta no existe, porque una
        // venta que no se pudo hacer no deja rastro en ninguna tabla.
        //
        // Solo si la consulta viene del POS de verdad. A este método también se
        // entra desde dentro —SustitutoQuiebreAviso lo usa para resolver el
        // equivalente, y el botón «Probar» de Configuración llega por ese mismo
        // camino— con un Request fabricado a mano, que no tiene ruta resuelta.
        // Sin esta condición, una prueba acabaría mandando mensajes reales a
        // clientes reales.
        if ($request->route() !== null && $alternativas && (float) ($d['base']['stock'] ?? 0) <= 0) {
            $this->encolarAvisoSustituto();
        }

        return response()->json([
            'base'         => $d['base'] ?? ['id' => (int) $id],
            'resoluble'    => (bool) ($d['resoluble'] ?? false),
            'criterio'     => $d['criterio'] ?? null,
            'alternativas' => $alternativas,
        ]);
    }

    /**
     * Encola el aviso «tenemos el equivalente» para los clientes alcanzados por
     * el quiebre.
     *
     * Es de frecuencia 'evento': el comando programado lo salta a propósito, así
     * que si no se encola desde acá el dueño ve el interruptor encendido y no
     * sale nada nunca.
     *
     * ENCOLAR, NUNCA ENVIAR, y todo envuelto: esto corre mientras el cajero
     * tiene al cliente delante esperando ver las alternativas. Un fallo
     * avisando no puede dejar la pantalla del puntero en blanco.
     *
     * A QUIÉN se le escribe lo decide SustitutoQuiebreAviso —clientes que
     * compraron ese producto hace poco, con teléfono válido y sin baja— y no
     * solo para este producto: la clase repasa todos los quiebres de la botica
     * y su huella de 30 días evita repetir. Por eso no se le pasa el id: el
     * disparador dice «hubo un quiebre con sustituto», no a quién avisar.
     *
     * El gasto se paga únicamente en el caso raro (quiebre + equivalente en
     * stock) y con el aviso encendido: apagado —como viene de fábrica— la
     * comprobación del interruptor corta antes de tocar nada.
     */
    private function encolarAvisoSustituto(): void
    {
        // CANDADO DE REENTRADA, y no es defensivo por gusto: para saber cuál es
        // el equivalente, SustitutoQuiebreAviso llama a este mismo pointer()
        // por cada producto en quiebre. Cada una de esas llamadas volvería a
        // ver «quiebre con alternativa» y volvería a disparar el aviso, que
        // volvería a llamar al pointer: recursión infinita hasta reventar el
        // proceso. El candado es estático porque la reentrada llega en OTRA
        // instancia del controlador, no en esta.
        if (self::$encolandoSustituto) return;

        try {
            $companyId = $this->companyId();
            if ($companyId <= 0) return;
            if (! class_exists(\App\Support\Avisos\Catalogo::class)) return;
            if (! \App\Support\Avisos\Catalogo::activo($companyId, 'sustituto_quiebre')) return;

            $cfg = \App\Support\WhatsApp::config($companyId);
            if (! $cfg['configurado'] || ! $cfg['enabled']) return;

            self::$encolandoSustituto = true;
            try {
                foreach (\App\Support\Avisos\SustitutoQuiebreAviso::mensajes($companyId, false) as $m) {
                    if (empty($m['numero']) || empty($m['texto'])) continue;
                    \App\Support\Avisos\Cola::encolar(
                        $companyId,
                        'sustituto_quiebre',
                        $m['numero'],
                        $m['texto'],
                        $m['dedupe'] ?? null,
                        (int) ($m['dedupe_horas'] ?? (24 * 30))
                    );
                }
            } finally {
                self::$encolandoSustituto = false;
            }
        } catch (\Throwable $e) {
            \Illuminate\Support\Facades\Log::warning('Puntero de precios: no se pudo encolar el aviso de sustituto por WhatsApp: ' . $e->getMessage());
        }
    }

    /**
     * ¿El producto se vende bajo su DCI? (nombre comercial que empieza por el
     * principio activo, p. ej. "PARACETAMOL 500 MG TABLETA"). Regla
     * determinística sobre datos reales del propio producto; para
     * combinaciones ("A + B") no aplica y devuelve false.
     */
    private function isDciNamed(array $p): bool
    {
        $principio = trim((string) ($p['principio'] ?? ''));
        $name      = trim((string) ($p['name'] ?? ''));
        if ($principio === '' || $name === '' || strpos($principio, '+') !== false) {
            return false;
        }
        $norm = static function (string $s): string {
            return preg_replace('/\s+/', ' ', trim(Str::upper(Str::ascii($s))));
        };
        return strpos($norm($name), $norm($principio)) === 0;
    }
}
