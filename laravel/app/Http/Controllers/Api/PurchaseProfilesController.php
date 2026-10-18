<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Http\Controllers\Api\Concerns\GeminiNarrator;
use App\Http\Controllers\Api\Concerns\MicroAppGate;
use Carbon\Carbon;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * PurchaseProfilesController — "Perfiles de compra" (microapp customers-repurchase, v2).
 *
 * Problema que resuelve: en la mayoría de boticas casi toda la venta sale como
 * "PÚBLICO EN GENERAL", sin DNI ni cliente. Un módulo que solo mira
 * `customer_id` ve un 1% del negocio y dice que todo es anónimo. Aquí se
 * perfila a TODOS los compradores a partir de su comportamiento:
 *
 *  1. IDENTIFICADOS — identidad = customer_id, si no documento, si no el nombre
 *     escrito en la boleta (descartando "público en general", "varios", etc.).
 *  2. ANÓNIMOS (pacientes probables) — para cada producto de tratamiento
 *     (crónico o recurrente) se encadenan los tickets anónimos que lo contienen
 *     cuando repiten cantidad, ritmo (intervalo regular), medio de pago, hora y
 *     canasta acompañante. Una cadena con ≥3 compras y ritmo estable es un
 *     "paciente probable": alguien que está enfermo y vuelve por lo mismo cada
 *     X días. Cadenas de distintos productos que comparten tickets se fusionan
 *     (es la misma persona llevando varias cosas).
 *
 * Para cada perfil se calcula su cadencia (mediana de días entre compras), la
 * próxima compra esperada y su ESTADO: activo · vuelve pronto · perdiendo
 * fidelización (ya se pasó de su ritmo) · perdido. El valor mensual permite
 * priorizar a quién recuperar.
 *
 * GEMINI (opcional, degradable): clasifica los productos recurrentes en
 * crónico / recurrente / agudo / ocasional con la condición que tratan y un
 * mensaje sugerido para el paciente (solo recibe nombres de productos, nunca
 * datos personales); y redacta la lectura del resumen a partir de agregados.
 * Sin API key, se usa una heurística por principio activo y la redacción fija.
 *
 * GEMINI SOLO DE NOCHE (26-09-2026). El POS llama a anonymousMatch en cada
 * cambio de canasta y antes el build() de una petición podía clasificar con
 * Gemini en línea: 3 intentos de 25 s encadenados, p99 de 39,5 s, hasta 5 de
 * los 6 workers de php-fpm ocupados y `POST /api/sales` a 2,3 s. Ahora:
 *  · Dentro de una petición, build() usa la clasificación GUARDADA (tabla
 *    perfiles_compra_clasificacion) y la heurística para lo que falte. Nunca
 *    llama a Gemini ($iaPermitida solo la enciende corridaNocturna()).
 *  · El comando `perfiles:clasificar-productos` (cron nocturno) clasifica lo
 *    pendiente con Gemini, lo persiste, recuerda el fallo y recalcula.
 *  · La caché sirve lo último (stale-while-revalidate) con candado: una sola
 *    petición reconstruye; las demás reciben el valor anterior al instante.
 *
 * PRIVACIDAD: documentos enmascarados; a la IA no viaja ningún dato personal.
 */
class PurchaseProfilesController extends Controller
{
    use MicroAppGate;
    use GeminiNarrator;

    /** Cuentas por cobrar cargadas en build(): por venta y por cliente. */
    private array $creditoPorVenta = [];
    private array $creditoPorCliente = [];

    /**
     * ¿Puede build() llamar a Gemini? SOLO la corrida nocturna la enciende.
     * En una petición HTTP (POS o pantallas) queda en false: se usa lo guardado
     * y la heurística. Es la regla que sacó a la IA de la venta.
     */
    private bool $iaPermitida = false;
    /** Pausa entre lotes de 40 en la corrida nocturna (límite por minuto de Gemini). */
    private float $pausaLotesIa = 0.0;
    /** Informe de la corrida nocturna: clasificados, pendientes, fallo. */
    private array $informeIa = [];

    private const SLUG = 'customers-repurchase';
    private const APP_NAME = 'Perfiles de compra';
    /** Sube al cambiar las reglas del motor: invalida la caché aunque no haya expirado. */
    private const VERSION = 'v8'; // v8: textos de tienda (clientes probables, productos) en vez de botica
    /**
     * Cuánto se considera FRESCO el cálculo: 8 h (antes 45 min). Los perfiles
     * miran 12 meses de ventas con ritmos de semanas; un día de ventas mueve
     * poco y recalcular cada 45 min solo multiplicaba las reconstrucciones en
     * horario de venta. 8 h cae dentro de las 6–12 h pedidas: el cálculo de la
     * noche se repite a media jornada y otra vez al final.
     */
    private const FRESCO = 28800;
    /**
     * Cuánto se GUARDA en caché: 48 h. Pasado FRESCO el valor sigue sirviendo
     * mientras una sola petición lo reconstruye; así nadie espera.
     */
    private const GUARDA = 172800;
    /** Candado de reconstrucción: build() sin Gemini tarda ~3 s; 120 s es holgura. */
    private const CANDADO_SEG = 120;
    private const CLASS_TTL = 2592000; // 30 días (clasificación en caché, solo sin la tabla)
    /** Lectura IA del resumen: la escribe la corrida nocturna y dura hasta la siguiente. */
    private const LECTURA_TTL = 93600; // 26 h
    /** Un fallo de Gemini no se reintenta hasta la noche siguiente (el cron corre cada 24 h). */
    private const FALLO_IA_TTL = 72000; // 20 h
    private const TABLA_CLASIF = 'perfiles_compra_clasificacion';

    private const MAX_TICKETS = 60000;
    private const MIN_CHAIN = 3;       // compras mínimas para un paciente probable (crónico)
    private const MIN_CHAIN_OTROS = 4; // …y para tratamientos no confirmados como crónicos
    private const MAX_CV = 0.5;        // regularidad mínima de los intervalos
    private const SCORE_MIN = 3.0;     // puntaje mínimo para pegar un ticket a una cadena

    /** Nombres de "cliente" que en realidad son mostrador. */
    private const NOMBRES_GENERICOS = ['publico en general', 'público en general', 'publico general', 'cliente varios', 'clientes varios', 'varios', 'sin nombre', 'anonimo', 'anónimo', 'consumidor final', 'cliente', 'mostrador', '-', '.', 'n/a', 'na', 'ninguno', 'general'];

    /** Principios activos de tratamiento crónico (fallback sin IA). */
    private const CRONICOS = [
        'enalapril' => 'Hipertensión', 'losartan' => 'Hipertensión', 'losartán' => 'Hipertensión', 'amlodipino' => 'Hipertensión', 'valsartan' => 'Hipertensión', 'captopril' => 'Hipertensión', 'atenolol' => 'Hipertensión', 'bisoprolol' => 'Hipertensión', 'carvedilol' => 'Hipertensión', 'hidroclorotiazida' => 'Hipertensión', 'furosemida' => 'Retención de líquidos', 'espironolactona' => 'Hipertensión',
        'metformina' => 'Diabetes', 'glibenclamida' => 'Diabetes', 'glimepirida' => 'Diabetes', 'insulina' => 'Diabetes', 'sitagliptina' => 'Diabetes', 'dapagliflozina' => 'Diabetes', 'empagliflozina' => 'Diabetes',
        'atorvastatina' => 'Colesterol', 'rosuvastatina' => 'Colesterol', 'simvastatina' => 'Colesterol', 'gemfibrozilo' => 'Triglicéridos', 'fenofibrato' => 'Triglicéridos',
        'levotiroxina' => 'Tiroides', 'eutirox' => 'Tiroides', 'metimazol' => 'Tiroides',
        'omeprazol' => 'Gastritis / reflujo', 'pantoprazol' => 'Gastritis / reflujo', 'esomeprazol' => 'Gastritis / reflujo', 'lansoprazol' => 'Gastritis / reflujo',
        'salbutamol' => 'Asma', 'budesonida' => 'Asma', 'fluticasona' => 'Asma', 'montelukast' => 'Asma / alergia', 'beclometasona' => 'Asma',
        'clopidogrel' => 'Cardiovascular', 'warfarina' => 'Anticoagulación', 'aspirina 100' => 'Cardiovascular', 'acido acetilsalicilico 100' => 'Cardiovascular', 'ácido acetilsalicílico 100' => 'Cardiovascular', 'digoxina' => 'Cardiovascular',
        'carbamazepina' => 'Epilepsia', 'valproato' => 'Epilepsia', 'acido valproico' => 'Epilepsia', 'ácido valproico' => 'Epilepsia', 'fenitoina' => 'Epilepsia', 'fenitoína' => 'Epilepsia', 'levetiracetam' => 'Epilepsia', 'lamotrigina' => 'Epilepsia',
        'sertralina' => 'Salud mental', 'fluoxetina' => 'Salud mental', 'escitalopram' => 'Salud mental', 'paroxetina' => 'Salud mental', 'risperidona' => 'Salud mental', 'quetiapina' => 'Salud mental', 'olanzapina' => 'Salud mental', 'alprazolam' => 'Ansiedad', 'clonazepam' => 'Ansiedad', 'haloperidol' => 'Salud mental',
        'tamsulosina' => 'Próstata', 'finasterida' => 'Próstata', 'alopurinol' => 'Gota', 'colchicina' => 'Gota',
        'anticonceptivo' => 'Anticoncepción', 'levonorgestrel' => 'Anticoncepción', 'etinilestradiol' => 'Anticoncepción', 'medroxiprogesterona' => 'Anticoncepción', 'noretisterona' => 'Anticoncepción', 'drospirenona' => 'Anticoncepción', 'mesigyna' => 'Anticoncepción', 'depo' => 'Anticoncepción',
        'sulfato ferroso' => 'Anemia', 'hierro' => 'Anemia', 'acido folico' => 'Gestación / anemia', 'ácido fólico' => 'Gestación / anemia', 'calcio' => 'Osteoporosis', 'alendronato' => 'Osteoporosis', 'vitamina d' => 'Suplemento',
        'prednisona' => 'Inflamación crónica', 'metotrexato' => 'Artritis', 'leflunomida' => 'Artritis', 'gabapentina' => 'Dolor neuropático', 'pregabalina' => 'Dolor neuropático', 'tramadol' => 'Dolor crónico',
        'pañal' => 'Cuidado del adulto / bebé', 'panal' => 'Cuidado del adulto / bebé', 'leche' => 'Nutrición', 'formula' => 'Nutrición', 'fórmula' => 'Nutrición', 'ensure' => 'Nutrición', 'glucerna' => 'Nutrición',
        'tira reactiva' => 'Insumos para diabetes', 'lanceta' => 'Insumos para diabetes', 'glucometro' => 'Insumos para diabetes', 'glucómetro' => 'Insumos para diabetes', 'jeringa insulina' => 'Insumos para diabetes',
    ];

    /** Nombres que nunca son un tratamiento (servicios de mostrador). */
    private const NO_TRATAMIENTO = '/servicio|impresion|impresión|copia|yape|plin|deposito|depósito|retiro|pago de|recarga|fotocopia|escaneo|envio|envío|delivery|bolsa/i';

    // ── Endpoints ───────────────────────────────────────────────────────────────

    /** GET /apphub/apps/customers-repurchase/profiles/summary?months=12&refresh=0 */
    public function summary(Request $request)
    {
        if ($g = $this->microGuard(self::SLUG, self::APP_NAME)) return $g;
        $data = $this->cached($request);
        if ($data === null) return $this->recalculando();
        $out = $data['resumen'];
        $out['lectura_ia'] = $this->lectura($data);
        return response()->json($out);
    }

    /**
     * POST /apphub/apps/customers-repurchase/anonymous-match
     *
     * Compara la canasta abierta en el POS con los perfiles anónimos del mismo
     * motor v2 que alimenta /profiles/{id}. Devuelve una sola coincidencia
     * probable y nunca devuelve nombre, documento, teléfono ni diagnóstico.
     */
    public function anonymousMatch(Request $request)
    {
        if ($g = $this->microGuard(self::SLUG, self::APP_NAME)) return $g;

        $items = $request->input('items', []);
        if (! is_array($items) || count($items) === 0) {
            return response()->json(['matched' => false, 'reason' => 'empty_cart']);
        }

        $cart = [];
        foreach (array_slice($items, 0, 30) as $item) {
            if (! is_array($item)) continue;
            $productId = (int) ($item['product_id'] ?? $item['id'] ?? 0);
            if ($productId > 0) $cart[(string) $productId] = max(0.01, (float) ($item['qty'] ?? 1));
        }
        if (! $cart) return response()->json(['matched' => false, 'reason' => 'no_product_signal']);

        // cached() comparte exactamente la misma ventana temporal y la misma
        // generación de IDs que la pantalla de perfiles (por defecto, 12 meses).
        // Con $diferir el POS NUNCA espera un cálculo: si está vencido recibe
        // el último valor y la reconstrucción (sin Gemini) corre después de
        // enviar la respuesta; si aún no hay ninguno, no hay coincidencia.
        $data = $this->cached($request, true);
        if ($data === null) return response()->json(['matched' => false, 'reason' => 'profiles_not_ready']);
        $total = max(0, (float) $request->input('total', 0));
        $cartCount = count($cart);
        $matches = [];

        foreach (($data['perfiles'] ?? []) as $profile) {
            if (($profile['tipo'] ?? '') !== 'anonimo') continue;

            $habitual = [];
            foreach (($profile['productos'] ?? []) as $product) {
                if (empty($product['habitual'])) continue;
                $productId = (int) ($product['product_id'] ?? 0);
                if ($productId > 0) $habitual[(string) $productId] = $product;
            }
            if (! $habitual) continue;

            $sharedIds = array_values(array_intersect(array_keys($cart), array_keys($habitual)));
            $sharedCount = count($sharedIds);
            $profileCount = count($habitual);
            $topProductPct = $sharedCount === 1 ? (int) ($habitual[$sharedIds[0]]['pct'] ?? 0) : 0;
            // Un solo producto solo avisa cuando es una huella muy dominante;
            // con dos productos compartidos la señal ya es una combinación.
            $anchor = $sharedCount === 1 && $cartCount === 1 && $topProductPct >= 75;
            if ($sharedCount < 2 && ! $anchor) continue;

            $basket = min(1, $sharedCount / max(2, min($cartCount, $profileCount)));
            $coverage = min(1, $sharedCount / max(1, $profileCount * 0.65));
            $avgTicket = (float) ($profile['ticket_promedio'] ?? 0);
            $amount = $total > 0 && $avgTicket > 0
                ? max(0, 1 - abs($total - $avgTicket) / max(1, $avgTicket))
                : 0.5;
            $score = min(0.98, 0.62 * $basket + 0.23 * $coverage + 0.15 * $amount);
            if ($score < 0.66) continue;

            $matches[] = [
                'profile_id' => $profile['id'],
                'confidence_pct' => (int) round($score * 100),
                'pattern' => $sharedCount === 1
                    ? 'Repite el producto ancla de un patrón recurrente.'
                    : 'Repite parte de la combinación habitual del patrón.',
                'products' => array_values(array_map(
                    fn ($id) => $habitual[$id]['nombre'] ?? ('Producto #' . $id),
                    $sharedIds
                )),
                'tickets_count' => (int) ($profile['compras'] ?? 0),
                'average_interval_days' => $profile['cadencia_dias'] ?? null,
                'avg_ticket' => $avgTicket,
                'next_purchase_estimate' => $profile['proxima_esperada'] ?? null,
                'estado' => $profile['estado'] ?? 'activo',
            ];
        }

        usort($matches, fn ($a, $b) => $b['confidence_pct'] <=> $a['confidence_pct']);
        return response()->json($matches
            ? [
                'matched' => true,
                'match' => $matches[0],
                'privacy_note' => 'Es una coincidencia de comportamiento, no una identidad confirmada.',
            ]
            : ['matched' => false, 'reason' => 'insufficient_match']);
    }

    /** GET /apphub/apps/customers-repurchase/profiles?months&estado&tipo&q&producto&orden&page&per_page */
    public function index(Request $request)
    {
        if ($g = $this->microGuard(self::SLUG, self::APP_NAME)) return $g;
        $data = $this->cached($request);
        if ($data === null) return $this->recalculando();
        $rows = $data['perfiles'];

        $estado = (string) $request->query('estado', '');
        $tipo = (string) $request->query('tipo', '');
        $q = mb_strtolower(trim((string) $request->query('q', '')));
        $producto = (int) $request->query('producto', 0);
        $orden = (string) $request->query('orden', 'prioridad');
        $credito = (string) $request->query('credito', ''); // pendiente | vencido

        $rows = array_values(array_filter($rows, function ($p) use ($estado, $tipo, $q, $producto, $credito) {
            if ($estado !== '' && $estado !== 'todos' && $p['estado'] !== $estado) return false;
            if ($credito === 'pendiente' && (float) ($p['credito']['saldo'] ?? 0) <= 0) return false;
            if ($credito === 'vencido' && (float) ($p['credito']['vencido'] ?? 0) <= 0) return false;
            if ($tipo !== '' && $tipo !== 'todos' && $p['tipo'] !== $tipo) return false;
            if ($producto > 0 && ! in_array($producto, array_column($p['productos'], 'product_id'), true)) return false;
            if ($q !== '') {
                $hay = mb_strtolower($p['etiqueta'] . ' ' . ($p['condicion'] ?? '') . ' ' . implode(' ', array_column($p['productos'], 'nombre')));
                if (mb_strpos($hay, $q) === false) return false;
            }
            return true;
        }));

        usort($rows, function ($a, $b) use ($orden) {
            switch ($orden) {
                case 'valor':    return $b['valor_mensual'] <=> $a['valor_mensual'];
                case 'atraso':   return $b['dias_atraso'] <=> $a['dias_atraso'];
                case 'ultima':   return strcmp($b['ultima_compra'], $a['ultima_compra']);
                case 'compras':  return $b['compras'] <=> $a['compras'];
                case 'deuda':    return (float) ($b['credito']['saldo'] ?? 0) <=> (float) ($a['credito']['saldo'] ?? 0);
                default:         return $b['prioridad'] <=> $a['prioridad'];
            }
        });

        $total = count($rows);
        $perPage = max(5, min(200, (int) $request->query('per_page', 25)));
        $page = max(1, (int) $request->query('page', 1));
        $slice = array_slice($rows, ($page - 1) * $perPage, $perPage);
        foreach ($slice as &$p) unset($p['tickets']); // el detalle va aparte

        return response()->json([
            'data' => $slice, 'total' => $total, 'page' => $page, 'per_page' => $perPage,
            'last_page' => max(1, (int) ceil($total / $perPage)),
            'periodo' => $data['resumen']['periodo'],
        ]);
    }

    /**
     * POST /apphub/apps/customers-repurchase/profiles/{id}/excluir  {motivo}
     * DELETE /apphub/apps/customers-repurchase/profiles/{id}/excluir
     * Dueños, personal y cuentas internas no son clientes: se sacan del análisis.
     * La exclusión se guarda en la configuración de la app (settings) y se
     * aplica al recalcular; además se excluye solo a quien coincide con un
     * usuario del sistema (nombre o DNI).
     */
    public function excluir(Request $request, string $id)
    {
        if ($g = $this->microGuard(self::SLUG, self::APP_NAME)) return $g;
        $data = $this->cached($request);
        if ($data === null) return $this->recalculando();
        $perfil = null; foreach ($data['perfiles'] as $p) if ($p['id'] === $id) { $perfil = $p; break; }
        if (! $perfil) return response()->json(['message' => 'Perfil no encontrado.'], 404);
        $lista = $this->exclusiones();
        $lista = array_values(array_filter($lista, fn ($e) => ($e['id'] ?? '') !== $id));
        $lista[] = ['id' => $id, 'clave' => $perfil['clave'] ?? null, 'etiqueta' => $perfil['etiqueta'], 'motivo' => mb_substr((string) $request->input('motivo', 'personal'), 0, 80), 'fecha' => Carbon::today()->toDateString(), 'por' => optional($request->user())->name];
        $this->guardarExclusiones($lista);
        $this->vencerCaches();
        return response()->json(['ok' => true, 'excluidos' => $lista]);
    }

    public function restaurar(Request $request, string $id)
    {
        if ($g = $this->microGuard(self::SLUG, self::APP_NAME)) return $g;
        $lista = array_values(array_filter($this->exclusiones(), fn ($e) => ($e['id'] ?? '') !== $id));
        $this->guardarExclusiones($lista);
        $this->vencerCaches();
        return response()->json(['ok' => true, 'excluidos' => $lista]);
    }

    private function instalacion()
    {
        $q = \App\Models\MicroAppInstallation::where('app_slug', self::SLUG);
        if (Schema::hasColumn('core_app_installations', 'company_id')) { $c = (clone $q)->where('company_id', $this->companyId())->first(); if ($c) return $c; }
        return $q->first();
    }

    private function exclusiones(): array
    {
        $inst = $this->instalacion();
        $set = $inst ? (array) ($inst->settings ?? []) : [];
        return array_values(array_filter((array) ($set['excluidos'] ?? []), 'is_array'));
    }

    private function guardarExclusiones(array $lista): void
    {
        $inst = $this->instalacion();
        if (! $inst) return;
        $set = (array) ($inst->settings ?? []);
        $set['excluidos'] = array_slice($lista, 0, 200);
        $inst->settings = $set; $inst->save();
    }

    /**
     * Tras excluir/restaurar: el cálculo guardado deja de ser fresco, pero NO
     * se borra — mientras la siguiente petición lo rehace, las demás (el POS)
     * siguen recibiendo el anterior. La marca es una hora: vale por fresco
     * solo lo que EMPEZÓ a calcularse después (un build en curso, que leyó las
     * exclusiones viejas, también queda vencido).
     */
    private function vencerCaches(): void
    {
        $cid = $this->companyId();
        Cache::put($this->claveVencido($cid), microtime(true), self::GUARDA);
        foreach ([6, 12, 24, 36, 3] as $m) { Cache::forget("pp:cartera:" . self::VERSION . ":{$cid}:{$m}"); Cache::forget("pp:lectura:" . self::VERSION . ":{$cid}:{$m}"); }
    }

    /** Usuarios del sistema (nombre y DNI) para reconocer al personal entre los "clientes". */
    private function personal(int $cid): array
    {
        if (! Schema::hasTable('users')) return [];
        $q = DB::table('users')->select('name', DB::raw(Schema::hasColumn('users', 'dni') ? 'dni' : 'NULL as dni'));
        if (Schema::hasColumn('users', 'company_id')) $q->where(fn ($w) => $w->where('company_id', $cid)->orWhereNull('company_id'));
        $out = [];
        foreach ($q->get() as $u) {
            $n = $this->normalizar((string) $u->name);
            $tokens = array_values(array_filter(explode(' ', $n), fn ($t) => mb_strlen($t) >= 3 && ! in_array($t, ['del', 'de', 'la', 'los', 'las', 'q.f.', 'qf', 'dr.', 'dra.', 'botica', 'farmacia', 'admin', 'administrador', 'vendedor', 'mostrador', 'encargado', 'compras', 'consulta', 'auditoria', 'auditoría', 'regente'], true)));
            if (count($tokens) >= 2 || ! empty($u->dni)) $out[] = ['tokens' => $tokens, 'dni' => preg_replace('/\D+/', '', (string) ($u->dni ?? ''))];
        }
        return $out;
    }

    private function esPersonal(string $nombre, string $doc, array $personal): bool
    {
        $n = ' ' . $this->normalizar($nombre) . ' ';
        $d = preg_replace('/\D+/', '', $doc);
        foreach ($personal as $u) {
            if ($u['dni'] !== '' && $d !== '' && $u['dni'] === $d) return true;
            if (count($u['tokens']) >= 2) { $hits = 0; foreach ($u['tokens'] as $t) if (mb_strpos($n, ' ' . $t . ' ') !== false) $hits++; if ($hits >= min(3, count($u['tokens']))) return true; }
        }
        return false;
    }

    /** GET /apphub/apps/customers-repurchase/profiles/{id}?months */
    public function show(Request $request, string $id)
    {
        if ($g = $this->microGuard(self::SLUG, self::APP_NAME)) return $g;
        $data = $this->cached($request);
        if ($data === null) return $this->recalculando();
        foreach ($data['perfiles'] as $p) {
            if ($p['id'] === $id) {
                $p['tratamientos'] = array_values(array_filter($data['tratamientos'], fn ($t) => in_array($t['product_id'], array_column($p['productos'], 'product_id'), true)));
                $p['prediccion'] = $this->prediccion($p, $data['perfiles']);
                return response()->json($p);
            }
        }
        return response()->json(['message' => 'Perfil no encontrado (puede haber cambiado al recalcular).'], 404);
    }

    /**
     * GET /apphub/apps/customers-repurchase/portfolio?months&tipo&cuadrante&q&page&per_page
     * Capa predictiva de TODA la cartera (conocidos y no conocidos): dinero en
     * riesgo, decisión por perfil y retornos esperados por semana con banda.
     */
    public function portfolio(Request $request)
    {
        if ($g = $this->microGuard(self::SLUG, self::APP_NAME)) return $g;
        $data = $this->cached($request);
        if ($data === null) return $this->recalculando();
        $cid = $this->companyId(); $months = max(3, min(36, (int) $request->query('months', 12)));
        $key = "pp:cartera:" . self::VERSION . ":{$cid}:{$months}";
        if ((string) $request->query('refresh', '0') === '1') Cache::forget($key);
        $cart = Cache::get($key);
        if (! is_array($cart)) { $cart = $this->cartera($data['perfiles']); Cache::put($key, $cart, self::FRESCO); }

        $rows = $cart['filas'];
        $tipo = (string) $request->query('tipo', ''); $cuad = (string) $request->query('cuadrante', ''); $q = mb_strtolower(trim((string) $request->query('q', '')));
        $rows = array_values(array_filter($rows, fn ($r) => ($tipo === '' || $r['tipo'] === $tipo) && ($cuad === '' || $r['cuadrante'] === $cuad) && ($q === '' || mb_strpos(mb_strtolower($r['etiqueta'] . ' ' . ($r['principal'] ?? '')), $q) !== false)));
        $total = count($rows);
        $perPage = max(5, min(200, (int) $request->query('per_page', 25))); $page = max(1, (int) $request->query('page', 1));
        return response()->json(['kpis' => $cart['kpis'], 'semanas' => $cart['semanas'], 'cuadrantes' => $cart['cuadrantes'], 'por_tipo' => $cart['por_tipo'], 'top' => array_slice($cart['filas'], 0, 10),
            'data' => array_slice($rows, ($page - 1) * $perPage, $perPage), 'total' => $total, 'page' => $page, 'per_page' => $perPage, 'last_page' => max(1, (int) ceil($total / $perPage)),
            'periodo' => $data['resumen']['periodo'], 'nota' => 'Valor en riesgo = valor esperado 90 días × probabilidad de abandono. Las tasas de respuesta a las acciones son típicas, no medidas aún en esta tienda.']);
    }

    private function cartera(array $perfiles): array
    {
        $filas = []; $sem = array_fill(1, 5, ['p' => 0.0, 'low' => 0.0, 'high' => 0.0]);
        $kp = ['esperado_90d' => 0.0, 'en_riesgo_90d' => 0.0, 'perfiles' => 0]; $porTipo = ['identificado' => ['perfiles' => 0, 'en_riesgo_90d' => 0.0, 'esperado_90d' => 0.0], 'anonimo' => ['perfiles' => 0, 'en_riesgo_90d' => 0.0, 'esperado_90d' => 0.0]];
        $cuad = ['persuadible' => ['n' => 0, 'en_riesgo' => 0.0], 'seguro' => ['n' => 0, 'en_riesgo' => 0.0], 'oportunidad' => ['n' => 0, 'en_riesgo' => 0.0], 'causa_perdida' => ['n' => 0, 'en_riesgo' => 0.0]];
        foreach ($perfiles as $p) {
            $pr = $this->prediccion($p, $perfiles);
            $c = $pr['retorno']['curva'];
            for ($w = 1; $w <= 5; $w++) { $a = min(30, $w * 7); $b = min(30, ($w - 1) * 7); if ($a === $b) continue; $sem[$w]['p'] += ($c[$a]['p'] - $c[$b]['p']) / 100; $sem[$w]['low'] += ($c[$a]['low'] - $c[$b]['low']) / 100; $sem[$w]['high'] += ($c[$a]['high'] - $c[$b]['high']) / 100; }
            $mejor = null; foreach ($pr['decision']['escenarios'] as $e) if ($e['clave'] === $pr['decision']['mejor']) $mejor = $e;
            $filas[] = ['id' => $p['id'], 'etiqueta' => $p['etiqueta'], 'tipo' => $p['tipo'], 'tipo_cliente' => $p['tipo_cliente'] ?? 'persona', 'estado' => $p['estado'], 'principal' => $p['principal']['nombre'] ?? null, 'condicion' => $p['condicion'] ?? null,
                'ciclos' => $pr['retraso']['ciclos'], 'p_volver_30' => $pr['retorno']['p30'], 'abandono_pct' => $pr['retorno']['abandono_pct'], 'cambio' => ! empty($pr['cambio']['detectado']),
                'valor_mensual' => $p['valor_mensual'], 'esperado_90d' => $pr['valor']['esperado_90d'], 'en_riesgo_90d' => $pr['valor']['en_riesgo_90d'],
                'cuadrante' => $pr['decision']['cuadrante'], 'decision' => $mejor ? $mejor['nombre'] : '', 'decision_clave' => $pr['decision']['mejor'], 'margen_esperado' => $mejor ? $mejor['margen_esperado'] : 0, 'telefono' => $p['telefono'] ?? null, 'credito_vencido' => (float) ($p['credito']['vencido'] ?? 0)];
            $kp['esperado_90d'] += $pr['valor']['esperado_90d']; $kp['en_riesgo_90d'] += $pr['valor']['en_riesgo_90d']; $kp['perfiles']++;
            $porTipo[$p['tipo']]['perfiles']++; $porTipo[$p['tipo']]['en_riesgo_90d'] += $pr['valor']['en_riesgo_90d']; $porTipo[$p['tipo']]['esperado_90d'] += $pr['valor']['esperado_90d'];
            $cuad[$pr['decision']['cuadrante']]['n']++; $cuad[$pr['decision']['cuadrante']]['en_riesgo'] += $pr['valor']['en_riesgo_90d'];
        }
        usort($filas, fn ($a, $b) => $b['en_riesgo_90d'] <=> $a['en_riesgo_90d']);
        $semanas = []; $acum = ['p' => 0.0, 'low' => 0.0, 'high' => 0.0];
        foreach ($sem as $w => $v) { if ($w > 5 || ($w - 1) * 7 >= 30) break; $acum['p'] += $v['p']; $acum['low'] += $v['low']; $acum['high'] += $v['high']; $semanas[] = ['semana' => $w, 'label' => 'Sem. ' . $w, 'retornos' => (int) round($v['p']), 'low' => (int) round($v['low']), 'high' => (int) round($v['high'])]; }
        $kp['retornos_30d'] = (int) round($acum['p']); $kp['retornos_30d_rango'] = [(int) round($acum['low']), (int) round($acum['high'])];
        $kp['esperado_90d'] = round($kp['esperado_90d'], 2); $kp['en_riesgo_90d'] = round($kp['en_riesgo_90d'], 2);
        $kp['persuadibles'] = $cuad['persuadible']['n']; $kp['en_riesgo_persuadibles'] = round($cuad['persuadible']['en_riesgo'], 2);
        foreach ($porTipo as &$t) { $t['en_riesgo_90d'] = round($t['en_riesgo_90d'], 2); $t['esperado_90d'] = round($t['esperado_90d'], 2); } unset($t);
        foreach ($cuad as &$c) $c['en_riesgo'] = round($c['en_riesgo'], 2); unset($c);
        return ['filas' => $filas, 'kpis' => $kp, 'semanas' => $semanas, 'cuadrantes' => $cuad, 'por_tipo' => $porTipo];
    }

    /** GET /apphub/apps/customers-repurchase/treatments?months */
    public function treatments(Request $request)
    {
        if ($g = $this->microGuard(self::SLUG, self::APP_NAME)) return $g;
        $data = $this->cached($request);
        if ($data === null) return $this->recalculando();
        return response()->json(['data' => $data['tratamientos'], 'periodo' => $data['resumen']['periodo']]);
    }

    // ── Cache ───────────────────────────────────────────────────────────────────

    /**
     * El cálculo de perfiles, servido de caché con «servir lo último».
     *
     *  · Fresco (menos de FRESCO): se devuelve tal cual.
     *  · Vencido o inexistente: SOLO quien consigue el candado reconstruye
     *    (build() sin Gemini, ~3 s). Los demás reciben al instante el último
     *    valor, aunque esté vencido, o null si nunca hubo ninguno. Ninguna
     *    petición espera la reconstrucción de otra.
     *  · $diferir (POS): ni siquiera quien toma el candado espera; recibe lo
     *    último y la reconstrucción corre en terminating(), después de enviar
     *    la respuesta (Response::send() cierra con fastcgi_finish_request).
     *
     * Null = no hay ningún valor y otro lo está calculando: anonymousMatch
     * responde sin coincidencia y las pantallas, «recalculando» (503).
     */
    private function cached(Request $request, bool $diferir = false): ?array
    {
        $cid = $this->companyId();
        $months = max(3, min(36, (int) $request->query('months', 12)));
        $key = $this->claveBuild($cid, $months);
        $forzar = (string) $request->query('refresh', '0') === '1';
        if ($forzar) Cache::forget("pp:lectura:" . self::VERSION . ":{$cid}:{$months}");

        $snap = $this->leerSnapshot($key);
        if (! $forzar && $this->esFresco($snap, $cid)) return $snap['data'];

        $candado = Cache::lock($this->claveCandado($cid, $months), self::CANDADO_SEG);
        if (! $candado->get()) return $snap['data'] ?? null; // otro ya reconstruye

        if ($diferir) {
            app()->terminating(function () use ($candado, $cid, $months) {
                try {
                    if (! $this->esFresco($this->leerSnapshot($this->claveBuild($cid, $months)), $cid)) $this->reconstruir($cid, $months);
                } catch (\Throwable $e) {
                    \Illuminate\Support\Facades\Log::warning("PurchaseProfiles: reconstrucción diferida c{$cid} m{$months} falló: " . $e->getMessage());
                } finally {
                    $candado->release();
                }
            });
            return $snap['data'] ?? null;
        }

        try {
            // Doble comprobación: otro pudo terminar justo antes del candado.
            if (! $forzar && $this->esFresco($s = $this->leerSnapshot($key), $cid)) return $s['data'];
            return $this->reconstruir($cid, $months);
        } finally {
            $candado->release();
        }
    }

    private function claveBuild(int $cid, int $months): string { return "pp:build:" . self::VERSION . ":{$cid}:{$months}"; }
    private function claveCandado(int $cid, int $months): string { return "pp:build-candado:" . self::VERSION . ":{$cid}:{$months}"; }
    private function claveVencido(int $cid): string { return "pp:vencido:" . self::VERSION . ":{$cid}"; }
    private function claveFalloIa(int $cid): string { return "pp:clasif-fallo:{$cid}"; }

    /**
     * Lee el sobre guardado {data, fresco_hasta, generado_ts}. Un valor del
     * formato anterior (el array de build() a secas, TTL 45 min) se acepta
     * como VENCIDO: tras el deploy se sirve mientras uno lo rehace.
     */
    private function leerSnapshot(string $key): ?array
    {
        $v = Cache::get($key);
        if (! is_array($v)) return null;
        if (isset($v['data'], $v['fresco_hasta']) && is_array($v['data'])) {
            return ['data' => $v['data'], 'fresco_hasta' => (int) $v['fresco_hasta'], 'generado_ts' => (float) ($v['generado_ts'] ?? 0)];
        }
        if (isset($v['resumen'], $v['perfiles'])) return ['data' => $v, 'fresco_hasta' => 0, 'generado_ts' => 0.0];
        return null;
    }

    private function esFresco(?array $snap, int $cid): bool
    {
        if (! $snap || $snap['fresco_hasta'] <= time()) return false;
        return $snap['generado_ts'] > (float) Cache::get($this->claveVencido($cid), 0);
    }

    /** build() + guardar el sobre. Quien llama ya tiene el candado. */
    private function reconstruir(int $cid, int $months): array
    {
        $inicio = microtime(true); // antes de leer exclusiones: ver vencerCaches()
        $data = $this->build($cid, $months);
        Cache::put($this->claveBuild($cid, $months), ['data' => $data, 'fresco_hasta' => time() + self::FRESCO, 'generado_ts' => $inicio], self::GUARDA);
        Cache::forget("pp:cartera:" . self::VERSION . ":{$cid}:{$months}"); // se deriva del build
        return $data;
    }

    private function recalculando()
    {
        return response()->json([
            'message' => 'Los perfiles de compra se están calculando. Vuelve a intentar en unos segundos.',
            'code' => 'profiles_recalculating',
        ], 503)->header('Retry-After', '5');
    }

    // ── Corrida nocturna (perfiles:clasificar-productos) ───────────────────────

    /**
     * ÚNICO camino con Gemini. La llama el comando nocturno con el tenant ya
     * enlazado. Clasifica con IA los productos pendientes (todos los lotes que
     * haga falta), los persiste, y deja recalculados los perfiles de $meses y
     * la lectura IA del resumen. Si Gemini falla, guarda el motivo y no se
     * reintenta hasta la noche siguiente (salvo $forzar).
     *
     * @return array{meses: array, perfiles: int, clasificados_ia: int, pendientes: int, ia: string, fallo: ?string}
     */
    public function corridaNocturna(int $cid, array $meses = [12], bool $forzar = false, float $pausaLotes = 4.0, bool $conIa = true): array
    {
        $fallo = Cache::get($this->claveFalloIa($cid));
        $hayClave = (string) env('GEMINI_API_KEY', '') !== '';
        $ia = ! $conIa ? 'desactivada' : (! $hayClave ? 'sin_clave' : ((is_array($fallo) && ! $forzar) ? 'omitida_por_fallo' : 'activa'));
        if ($ia === 'omitida_por_fallo') {
            \Illuminate\Support\Facades\Log::info("PurchaseProfiles c{$cid}: Gemini omitido; falló el " . ($fallo['fecha'] ?? '¿?') . ' (' . ($fallo['motivo'] ?? '') . '). Se reintenta la próxima noche.');
        }

        $this->iaPermitida = $ia === 'activa';
        $this->pausaLotesIa = max(0.0, $pausaLotes);
        $this->informeIa = ['clasificados' => 0, 'pendientes' => 0, 'fallo' => null];
        $perfiles = 0;
        try {
            foreach (array_values(array_unique(array_map(fn ($m) => max(3, min(36, (int) $m)), $meses))) as $m) {
                // De noche SÍ se espera el candado (hasta 60 s): nadie más debe
                // reconstruir a la vez, y aquí no hay un cliente esperando.
                $data = Cache::lock($this->claveCandado($cid, $m), self::CANDADO_SEG)
                    ->block(60, fn () => $this->reconstruir($cid, $m));
                if ($m === 12 || $perfiles === 0) $perfiles = count($data['perfiles'] ?? []);
                // La lectura IA se rehace con los datos recién calculados.
                if ($this->iaPermitida && ! $this->informeIa['fallo']) {
                    Cache::forget("pp:lectura:" . self::VERSION . ":{$cid}:{$m}");
                    $this->lectura($data, $cid);
                }
            }
        } finally {
            $this->iaPermitida = false;
        }

        return ['meses' => $meses, 'perfiles' => $perfiles, 'clasificados_ia' => $this->informeIa['clasificados'],
            'pendientes' => $this->informeIa['pendientes'], 'ia' => $this->informeIa['fallo'] ? 'fallo' : $ia, 'fallo' => $this->informeIa['fallo']];
    }

    /** Meses con un cálculo en caché además del de 12 (la pantalla deja elegir 3–36). */
    public function mesesEnCache(int $cid): array
    {
        $out = [12];
        foreach ([3, 6, 24, 36] as $m) if ($this->leerSnapshot($this->claveBuild($cid, $m))) $out[] = $m;
        return $out;
    }

    // ── Motor ───────────────────────────────────────────────────────────────────

    private function build(int $cid, int $months): array
    {
        $desde = Carbon::now()->subMonthsNoOverflow($months)->startOfDay();
        $hoy = Carbon::today();
        $periodo = ['meses' => $months, 'desde' => $desde->toDateString(), 'hasta' => $hoy->toDateString()];
        $vacio = ['resumen' => ['disponible' => false, 'periodo' => $periodo, 'kpis' => [], 'estados' => [], 'tipos_tratamiento' => [], 'top_fuga' => []], 'perfiles' => [], 'tratamientos' => []];
        if (! Schema::hasTable('sales') || ! Schema::hasTable('sale_items')) return $vacio;

        $hasCust = Schema::hasColumn('sales', 'customer_id');
        $hasDoc = Schema::hasColumn('sales', 'customer_document');
        $hasTerm = Schema::hasColumn('sales', 'terminal_code');
        $rows = DB::select(
            "SELECT s.id, s.created_at, COALESCE(s.total,0) AS total,
                    COALESCE(NULLIF(TRIM(s.payment_method),''),'') AS pago,
                    " . ($hasCust ? 's.customer_id' : 'NULL') . " AS customer_id,
                    " . ($hasDoc ? "NULLIF(TRIM(COALESCE(s.customer_document,'')),'')" : 'NULL') . " AS doc,
                    NULLIF(TRIM(COALESCE(s.customer_name,'')),'') AS nombre,
                    " . ($hasTerm ? 's.terminal_code' : 'NULL') . " AS terminal
             FROM sales s
             WHERE s.company_id = ? AND s.created_at >= ? AND {$this->notVoid('s')}
             ORDER BY s.created_at, s.id
             LIMIT " . self::MAX_TICKETS,
            [$cid, $desde]
        );
        if (! $rows) return $vacio;

        // Tickets indexados.
        $tickets = [];
        foreach ($rows as $r) {
            $ts = Carbon::parse($r->created_at);
            $tickets[(int) $r->id] = [
                'id' => (int) $r->id, 'ts' => $ts->timestamp, 'fecha' => $ts->toDateString(), 'hora' => (int) $ts->format('G'),
                'total' => (float) $r->total, 'pago' => (string) $r->pago, 'terminal' => (string) ($r->terminal ?? ''),
                'clave' => $this->claveIdentidad($r), 'nombre' => (string) ($r->nombre ?? ''), 'doc' => (string) ($r->doc ?? ''), 'customer_id' => $r->customer_id ? (int) $r->customer_id : null,
                'items' => [], // product_id => qty
            ];
        }

        // Ítems (en lotes) con datos del producto.
        $hasService = Schema::hasColumn('products', 'is_service');
        $hasPatol = Schema::hasTable('patologias') && Schema::hasColumn('products', 'patologia_id');
        $hasPA = Schema::hasTable('principios_activos') && Schema::hasColumn('products', 'principio_activo_id');
        $productos = []; // id => ['nombre','servicio','patologia','principio']
        foreach (array_chunk(array_keys($tickets), 3000) as $chunk) {
            $q = DB::table('sale_items as si')->whereIn('si.sale_id', $chunk)->whereNotNull('si.product_id')
                ->leftJoin('products as p', 'p.id', '=', 'si.product_id')
                ->selectRaw('si.sale_id, si.product_id, COALESCE(NULLIF(p.name,\'\'), si.product_name) AS nombre, si.qty' . ($hasService ? ', COALESCE(p.is_service,false) AS servicio' : ', false AS servicio') . (Schema::hasColumn('products', 'cost') ? ', COALESCE(p.cost,0) AS cost' : ', 0 AS cost'));
            if ($hasPatol) { $q->leftJoin('patologias as pt', 'pt.id', '=', 'p.patologia_id'); $q->addSelect(DB::raw('pt.name AS patologia')); }
            if ($hasPA) { $q->leftJoin('principios_activos as pa', 'pa.id', '=', 'p.principio_activo_id'); $q->addSelect(DB::raw('pa.name AS principio')); }
            foreach ($q->get() as $it) {
                $sid = (int) $it->sale_id; $pid = (int) $it->product_id;
                if (! isset($tickets[$sid])) continue;
                $tickets[$sid]['items'][$pid] = ($tickets[$sid]['items'][$pid] ?? 0) + (float) $it->qty;
                if ((float) $it->cost > 0) { $tickets[$sid]['costo'] = ($tickets[$sid]['costo'] ?? 0) + (float) $it->qty * (float) $it->cost; $tickets[$sid]['venta_con_costo'] = ($tickets[$sid]['venta_con_costo'] ?? 0) + (float) $it->qty * (float) $it->cost; }
                if (! isset($productos[$pid])) {
                    $productos[$pid] = ['nombre' => (string) $it->nombre, 'servicio' => (bool) $it->servicio || preg_match(self::NO_TRATAMIENTO, (string) $it->nombre) === 1,
                        'patologia' => (string) ($it->patologia ?? ''), 'principio' => (string) ($it->principio ?? '')];
                }
            }
        }

        // ── Crédito (fiado): cuentas por cobrar por venta y por cliente ──
        $creditoPorVenta = []; $creditoPorCliente = [];
        if (Schema::hasTable('accounts_receivable')) {
            foreach (DB::table('accounts_receivable')->where('company_id', $cid)->select('id', 'sale_id', 'customer_id', 'amount', 'paid_amount', 'status', 'due_date', 'created_at')->get() as $r) {
                $saldo = max(0.0, (float) $r->amount - (float) $r->paid_amount);
                $abierto = in_array((string) $r->status, ['pendiente', 'parcial'], true);
                $vencido = $abierto && $r->due_date && Carbon::parse($r->due_date)->lt($hoy);
                $doc = ['id' => (int) $r->id, 'sale_id' => $r->sale_id ? (int) $r->sale_id : null, 'customer_id' => $r->customer_id ? (int) $r->customer_id : null, 'monto' => round((float) $r->amount, 2), 'saldo' => round($abierto ? $saldo : 0, 2), 'vencido' => $vencido, 'due_date' => $r->due_date ? Carbon::parse($r->due_date)->toDateString() : null, 'fecha' => Carbon::parse($r->created_at)->toDateString()];
                if ($doc['sale_id']) $creditoPorVenta[$doc['sale_id']] = $doc;
                if ($doc['customer_id']) $creditoPorCliente[$doc['customer_id']][] = $doc;
            }
        }
        $this->creditoPorVenta = $creditoPorVenta; $this->creditoPorCliente = $creditoPorCliente;

        // ── Conteo de tickets por producto (todos y anónimos) ──
        $tkProd = []; $tkProdAnon = [];
        foreach ($tickets as $t) {
            foreach ($t['items'] as $pid => $qty) {
                $tkProd[$pid] = ($tkProd[$pid] ?? 0) + 1;
                if ($t['clave'] === null) $tkProdAnon[$pid] = ($tkProdAnon[$pid] ?? 0) + 1;
            }
        }

        // ── Clasificación de productos candidatos (crónico / recurrente / agudo / ocasional) ──
        $candidatos = array_filter(array_keys($tkProd), fn ($pid) => ($tkProd[$pid] ?? 0) >= 3 && ! ($productos[$pid]['servicio'] ?? true));
        usort($candidatos, fn ($a, $b) => $tkProd[$b] <=> $tkProd[$a]);
        $candidatos = array_slice($candidatos, 0, 400);
        $clasif = $this->clasificarProductos($cid, $candidatos, $productos);

        // ── 1) Perfiles identificados ──
        $porClave = [];
        foreach ($tickets as $t) if ($t['clave'] !== null) $porClave[$t['clave']][] = $t['id'];
        $perfiles = [];
        $identUnicos = 0;
        $contactos = $this->contactos($cid, array_filter(array_map(fn ($t) => $t['customer_id'], $tickets)));
        $exclusiones = $this->exclusiones(); $personal = $this->personal($cid);
        $clavesExcluidas = array_filter(array_column($exclusiones, 'clave')); $idsExcluidos = array_column($exclusiones, 'id');
        $excluidos = [];
        foreach ($porClave as $clave => $ids) {
            if (count($ids) < 2) { $identUnicos++; continue; }
            $t0 = $tickets[$ids[0]];
            $idPerfil = 'i' . substr(md5($cid . '|' . $clave), 0, 10);
            $contacto = $t0['customer_id'] ? ($contactos[$t0['customer_id']] ?? []) : [];
            $nombreId = $t0['nombre'] ?: ($contacto['nombre'] ?? ''); $docId = $t0['doc'] ?: ($contacto['doc'] ?? '');
            if (in_array($clave, $clavesExcluidas, true) || in_array($idPerfil, $idsExcluidos, true)) { $excluidos[] = ['id' => $idPerfil, 'etiqueta' => $this->nombreVisible($nombreId) ?: $clave, 'motivo' => 'excluido a mano', 'compras' => count($ids)]; continue; }
            if ($this->esPersonal($nombreId, $docId, $personal)) { $excluidos[] = ['id' => $idPerfil, 'etiqueta' => $this->nombreVisible($nombreId), 'motivo' => 'usuario del sistema', 'compras' => count($ids)]; continue; }
            $p = $this->perfilDesde($ids, $tickets, $productos, $clasif, $hoy, 'identificado');
            if (! $p) continue;
            $p['id'] = $idPerfil; $p['clave'] = $clave;
            $p['etiqueta'] = $this->nombreVisible($t0['nombre']) ?: 'Cliente ' . ($t0['customer_id'] ?: substr(md5($clave), 0, 6));
            $p['documento'] = $this->maskDoc($t0['doc'] ?: ($contactos[$t0['customer_id']]['doc'] ?? null));
            $p['telefono'] = $t0['customer_id'] ? ($contactos[$t0['customer_id']]['telefono'] ?? null) : null;
            $p['customer_id'] = $t0['customer_id'];
            $p['confianza_pct'] = 100;
            $contacto = $t0['customer_id'] ? ($contactos[$t0['customer_id']] ?? []) : [];
            if ($this->esEmpresa($t0['nombre'] ?: ($contacto['nombre'] ?? ''), $t0['doc'] ?: ($contacto['doc'] ?? ''), $contacto['tipo_doc'] ?? '')) {
                // Un RUC o una razón social compra insumos para su negocio, no un tratamiento propio:
                // no se le atribuye ninguna condición de salud.
                $p['tipo_cliente'] = 'empresa';
                $p['tipo_tratamiento'] = 'negocio';
                $p['condicion'] = 'Compra para su negocio';
                $p['productos'] = array_map(fn ($x) => $x + ['condicion' => null], array_map(fn ($x) => array_diff_key($x, ['condicion' => 1]), $p['productos']));
                $p['accion'] = $p['estado'] === 'perdiendo' || $p['estado'] === 'perdido'
                    ? 'Es un cliente institucional: llamar para retomar el pedido recurrente y ofrecer precio por volumen o entrega programada.'
                    : 'Cliente institucional: mantener stock de sus insumos habituales y proponer un pedido programado.';
            } else {
                $p['tipo_cliente'] = 'persona';
            }
            $perfiles[] = $p;
        }

        // ── 2) Pacientes probables (anónimos) por encadenamiento ──
        $anonIds = array_keys(array_filter($tickets, fn ($t) => $t['clave'] === null));
        $cadenas = []; // lista de arrays de ticket ids
        foreach ($tkProdAnon as $pid => $n) {
            if ($n < self::MIN_CHAIN || ($productos[$pid]['servicio'] ?? true)) continue;
            $tipo = $clasif[$pid]['tipo'] ?? 'desconocido';
            if (in_array($tipo, ['agudo', 'ocasional'], true)) continue; // Panadol suelto nunca arma un paciente
            $lista = [];
            foreach ($anonIds as $sid) if (isset($tickets[$sid]['items'][$pid])) $lista[] = $sid;
            foreach ($this->encadenar($lista, $pid, $tickets, $tipo) as $c) $cadenas[] = $c;
        }
        // Fusión de cadenas que comparten tickets (misma persona, varios tratamientos).
        $grupos = $this->fusionar($cadenas);
        $patronesCerrados = 0;
        foreach ($grupos as $ids) {
            $p = $this->perfilDesde($ids, $tickets, $productos, $clasif, $hoy, 'anonimo');
            if (! $p) continue;
            // Un ciclo corto que terminó hace tiempo (p.ej. 3 inyecciones) es un
            // tratamiento concluido, no un paciente que se fue.
            if ($p['estado'] === 'perdido' && $p['compras'] < 5 && $p['tipo_tratamiento'] !== 'cronico') { $patronesCerrados++; continue; }
            // Fusión incoherente (ritmo irregular o cadencia imposible para una persona): no es un perfil.
            if (($p['cadencia_dias'] ?? 0) < 5 || ($p['regularidad_pct'] ?? 0) < 35) { $patronesCerrados++; continue; }
            sort($ids);
            $p['id'] = 'a' . substr(md5($cid . '|' . implode(',', $ids)), 0, 10);
            if (in_array($p['id'], $idsExcluidos, true)) { $excluidos[] = ['id' => $p['id'], 'etiqueta' => 'Paciente probable', 'motivo' => 'excluido a mano', 'compras' => count($ids)]; continue; }
            $principal = $p['principal']['nombre'] ?? ($p['productos'][0]['nombre'] ?? 'tratamiento');
            $p['etiqueta'] = 'Paciente probable · ' . $this->nombreCorto($principal);
            $p['documento'] = null; $p['telefono'] = null; $p['customer_id'] = null; $p['tipo_cliente'] = 'persona';
            $perfiles[] = $p;
        }

        // ── Prioridad (a quién recuperar primero) ──
        foreach ($perfiles as &$p) {
            $pesoEstado = ['perdiendo' => 1.0, 'por_vencer' => 0.55, 'perdido' => 0.35, 'activo' => 0.1][$p['estado']] ?? 0.1;
            $p['prioridad'] = round($pesoEstado * ($p['valor_mensual'] + 5 + 0.5 * (float) ($p['credito']['vencido'] ?? 0)) * (0.5 + $p['confianza_pct'] / 200), 2);
        }
        unset($p);

        // ── Tratamientos (vista por producto) ──
        $tratamientos = $this->tratamientos($perfiles, $productos, $clasif, $tkProd);

        // ── Resumen ──
        $estados = ['activo' => 0, 'por_vencer' => 0, 'perdiendo' => 0, 'perdido' => 0];
        $valorEstados = $estados; $tipos = ['identificado' => 0, 'anonimo' => 0];
        $tiposTrat = [];
        foreach ($perfiles as $p) {
            $estados[$p['estado']]++; $valorEstados[$p['estado']] += $p['valor_mensual']; $tipos[$p['tipo']]++;
            $tt = $p['tipo_tratamiento'] ?? 'desconocido';
            $tiposTrat[$tt] = ($tiposTrat[$tt] ?? 0) + 1;
        }
        $conCredito = 0; $saldoCredito = 0.0; $vencidoCredito = 0.0; $perdiendoConDeuda = 0; $vencidoPerdiendo = 0.0;
        foreach ($perfiles as $p) {
            if (empty($p['credito']) || $p['credito']['saldo'] <= 0) continue;
            $conCredito++; $saldoCredito += $p['credito']['saldo']; $vencidoCredito += $p['credito']['vencido'];
            if ($p['credito']['vencido'] > 0 && in_array($p['estado'], ['perdiendo', 'perdido'], true)) { $perdiendoConDeuda++; $vencidoPerdiendo += $p['credito']['vencido']; }
        }
        $tkIdent = count(array_filter($tickets, fn ($t) => $t['clave'] !== null));
        $tkEnPerfil = 0; foreach ($perfiles as $p) $tkEnPerfil += $p['compras'];
        $topFuga = array_values(array_filter($tratamientos, fn ($t) => $t['perdiendo'] > 0));
        usort($topFuga, fn ($a, $b) => $b['valor_perdiendo'] <=> $a['valor_perdiendo']);

        $resumen = [
            'disponible' => true, 'periodo' => $periodo,
            'kpis' => [
                'tickets_analizados' => count($tickets), 'tickets_identificados' => $tkIdent,
                'pct_identificados' => count($tickets) ? round($tkIdent / count($tickets) * 100, 1) : 0,
                'tickets_en_perfiles' => $tkEnPerfil, 'pct_tickets_en_perfiles' => count($tickets) ? round($tkEnPerfil / count($tickets) * 100, 1) : 0,
                'perfiles' => count($perfiles), 'perfiles_identificados' => $tipos['identificado'], 'perfiles_anonimos' => $tipos['anonimo'],
                'compradores_unicos_identificados' => $identUnicos,
                'perdiendo' => $estados['perdiendo'], 'valor_mensual_perdiendo' => round($valorEstados['perdiendo'], 2),
                'por_vencer' => $estados['por_vencer'], 'valor_mensual_por_vencer' => round($valorEstados['por_vencer'], 2),
                'activos' => $estados['activo'], 'valor_mensual_activos' => round($valorEstados['activo'], 2),
                'perdidos' => $estados['perdido'], 'valor_mensual_perdidos' => round($valorEstados['perdido'], 2),
                'valor_mensual_total' => round(array_sum($valorEstados), 2),
                'perfiles_con_credito' => $conCredito, 'credito_saldo' => round($saldoCredito, 2), 'credito_vencido' => round($vencidoCredito, 2),
                'perdiendo_con_deuda' => $perdiendoConDeuda, 'credito_vencido_perdiendo' => round($vencidoPerdiendo, 2),
                'tratamientos_recurrentes' => count($tratamientos), 'patrones_cerrados' => $patronesCerrados,
                'productos_clasificados' => count($clasif), 'productos_clasificados_ia' => count(array_filter($clasif, fn ($c) => ($c['fuente'] ?? '') === 'ia')),
                'ia_activa' => (string) env('GEMINI_API_KEY', '') !== '',
            ],
            'estados' => array_map(fn ($k) => ['estado' => $k, 'perfiles' => $estados[$k], 'valor_mensual' => round($valorEstados[$k], 2)], array_keys($estados)),
            'tipos_tratamiento' => array_map(fn ($k) => ['tipo' => $k, 'perfiles' => $tiposTrat[$k]], array_keys($tiposTrat)),
            'top_fuga' => array_slice($topFuga, 0, 8),
            'excluidos' => array_merge($excluidos, array_map(fn ($e) => ['id' => $e['id'], 'etiqueta' => $e['etiqueta'] ?? '', 'motivo' => ($e['motivo'] ?? 'excluido a mano') . ' (sin compras en el período)', 'compras' => 0], array_filter($exclusiones, fn ($e) => ! in_array($e['id'], array_column($excluidos, 'id'), true)))),
            'metodo' => 'Identidad por cliente, documento o nombre de la boleta; sin identidad, cadenas de tickets que repiten el mismo producto con cantidad, ritmo, pago y hora parecidos (≥3 compras, intervalos regulares). Estado según la propia cadencia de cada perfil.',
        ];

        return ['resumen' => $resumen, 'perfiles' => $perfiles, 'tratamientos' => $tratamientos];
    }

    /** Identidad de una boleta: cliente > documento > nombre real. Null = mostrador. */
    private function claveIdentidad($r): ?string
    {
        if (! empty($r->customer_id)) return 'c:' . (int) $r->customer_id;
        $doc = preg_replace('/\s+/', '', (string) ($r->doc ?? ''));
        if ($doc !== '' && strlen($doc) >= 6 && ! preg_match('/^0+$|^9{8,}$/', $doc)) return 'd:' . $doc;
        $n = $this->normalizar((string) ($r->nombre ?? ''));
        if ($n === '' || mb_strlen($n) < 5 || in_array($n, self::NOMBRES_GENERICOS, true)) return null;
        if (preg_match('/publico|público|varios|general|mostrador/', $n)) return null;
        return 'n:' . $n;
    }

    /** RUC (11 dígitos / tipo 'ruc' o '6') o razón social con forma societaria o rubro institucional. */
    private function esEmpresa(string $nombre, string $doc, string $tipoDoc): bool
    {
        $d = preg_replace('/\D+/', '', $doc);
        if (in_array($tipoDoc, ['ruc', '6'], true) || strlen($d) === 11) return true;
        $n = mb_strtoupper($nombre);
        return (bool) preg_match('/\b(S\.?A\.?C?\.?|S\.?R\.?L\.?|E\.?I\.?R\.?L\.?|S\.?A\.?|SOCIEDAD|EMPRESA|CONSORCIO|CORPORACION|CORPORACIÓN|ASOCIACION|ASOCIACIÓN|VETERINARI[AO]|CLINICA|CLÍNICA|CONSULTORIO|POLICLINICO|HOSPITAL|POSTA|BOTICA|FARMACIA|DROGUERIA|LABORATORIO|COLEGIO|INSTITUTO|MUNICIPALIDAD|MINISTERIO|IGLESIA|RESTAURANT|HOTEL|SPA|GRIFO|MINIMARKET|BODEGA|INVERSIONES|SERVICIOS|COMERCIAL|DISTRIBUIDORA|IMPORTACIONES|CONSTRUCTORA|TRANSPORTES)\b/u', $n);
    }

    private function normalizar(string $v): string
    {
        $v = mb_strtolower(trim($v));
        $v = preg_replace('/\s+/', ' ', $v);
        return trim($v, " .,-");
    }

    /**
     * Encadena tickets anónimos de un producto en compradores probables.
     * Un ticket se pega a la cadena con mejor puntaje si supera el umbral; si
     * no, abre una cadena nueva. Puntaje: regularidad del intervalo, misma
     * cantidad, mismo pago, hora parecida y canasta acompañante parecida.
     */
    private function encadenar(array $ids, int $pid, array $tickets, string $tipo): array
    {
        $maxPrimerGap = $tipo === 'cronico' ? 75 : 60;
        $cadenas = []; // ['ids'=>[], 'gaps'=>[], 'last'=>ts, 'qty'=>[], 'pago'=>[], 'hora'=>[], 'otros'=>[]]
        foreach ($ids as $sid) {
            $t = $tickets[$sid];
            $qty = (float) $t['items'][$pid];
            $otros = array_diff(array_keys($t['items']), [$pid]);
            $best = null; $bestScore = 0.0;
            foreach ($cadenas as $ci => $c) {
                $gap = ($t['ts'] - $c['last']) / 86400;
                if ($gap < 3) continue;
                if ($c['gaps']) {
                    $E = $this->mediana($c['gaps']);
                    if ($gap > 2.2 * $E || $gap < 0.45 * $E) continue;
                    $reg = 1 - min(1, abs($gap - $E) / max(1, $E));
                } else {
                    if ($gap > $maxPrimerGap) continue;
                    $reg = 0.5;
                }
                $qref = $this->mediana($c['qty']);
                $score = 1.5 * $reg
                    + (abs($qty - $qref) < 0.01 ? 1.5 : (($qref > 0 && $qty / $qref >= 0.5 && $qty / $qref <= 2) ? 0.5 : 0))
                    + ($t['pago'] !== '' && $t['pago'] === $c['pago'] ? 0.6 : 0)
                    + (abs($t['hora'] - $c['hora']) <= 2 ? 0.6 : 0)
                    + 1.2 * $this->jaccard($otros, $c['otros']);
                if ($score > $bestScore) { $bestScore = $score; $best = $ci; }
            }
            if ($best !== null && $bestScore >= self::SCORE_MIN) {
                $c =& $cadenas[$best];
                $c['gaps'][] = ($t['ts'] - $c['last']) / 86400;
                $c['ids'][] = $sid; $c['last'] = $t['ts']; $c['qty'][] = $qty;
                $c['pago'] = $t['pago'] ?: $c['pago']; $c['hora'] = (int) round(($c['hora'] + $t['hora']) / 2);
                $c['otros'] = array_values(array_unique(array_merge($c['otros'], $otros)));
                unset($c);
            } else {
                $cadenas[] = ['ids' => [$sid], 'gaps' => [], 'last' => $t['ts'], 'qty' => [$qty], 'pago' => $t['pago'], 'hora' => $t['hora'], 'otros' => array_values($otros)];
            }
        }
        $out = [];
        $minimo = $tipo === 'cronico' ? self::MIN_CHAIN : self::MIN_CHAIN_OTROS;
        foreach ($cadenas as $c) {
            $n = count($c['ids']);
            if ($n < $minimo) continue;
            if ($this->cv($c['gaps']) > self::MAX_CV) continue;
            if ($this->mediana($c['gaps']) < 5) continue; // ritmo diario = curso corto, no fidelización
            $out[] = $c['ids'];
        }
        return $out;
    }

    /** Une cadenas que comparten ≥2 tickets (o ≥50% de la menor). */
    private function fusionar(array $cadenas): array
    {
        $parent = range(0, count($cadenas) - 1);
        $find = function ($x) use (&$parent, &$find) { while ($parent[$x] !== $x) { $parent[$x] = $parent[$parent[$x]]; $x = $parent[$x]; } return $x; };
        $porTicket = [];
        foreach ($cadenas as $i => $ids) foreach ($ids as $sid) $porTicket[$sid][] = $i;
        $comunes = [];
        foreach ($porTicket as $lista) {
            $lista = array_values(array_unique($lista));
            for ($a = 0; $a < count($lista); $a++) for ($b = $a + 1; $b < count($lista); $b++) {
                $k = min($lista[$a], $lista[$b]) . ':' . max($lista[$a], $lista[$b]);
                $comunes[$k] = ($comunes[$k] ?? 0) + 1;
            }
        }
        foreach ($comunes as $k => $n) {
            [$a, $b] = array_map('intval', explode(':', $k));
            $menor = min(count($cadenas[$a]), count($cadenas[$b]));
            if ($n >= max(2, $menor * 0.5)) $parent[$find($a)] = $find($b);
        }
        $grupos = [];
        foreach ($cadenas as $i => $ids) foreach ($ids as $sid) $grupos[$find($i)][$sid] = true;
        return array_map(fn ($g) => array_keys($g), array_values($grupos));
    }

    /** Construye el perfil (común a identificados y anónimos) desde sus tickets. */
    private function perfilDesde(array $ids, array $tickets, array $productos, array $clasif, Carbon $hoy, string $tipo): ?array
    {
        usort($ids, fn ($a, $b) => $tickets[$a]['ts'] <=> $tickets[$b]['ts']);
        $n = count($ids);
        if ($n < 2) return null;
        $gaps = []; $total = 0.0; $prodTk = []; $prodQty = []; $pagos = []; $horas = [];
        $prev = null; $prevFecha = null; $visitas = 0;
        foreach ($ids as $sid) {
            $t = $tickets[$sid];
            // El ritmo se mide entre DÍAS distintos de compra: dos boletas el mismo día son una sola visita.
            if ($t['fecha'] !== $prevFecha) { if ($prev !== null) $gaps[] = max(0.0, ($t['ts'] - $prev) / 86400); $prev = $t['ts']; $prevFecha = $t['fecha']; $visitas++; }
            $total += $t['total'];
            $pagos[$t['pago'] ?: '—'] = ($pagos[$t['pago'] ?: '—'] ?? 0) + 1; $horas[] = $t['hora'];
            foreach ($t['items'] as $pid => $q) { $prodTk[$pid] = ($prodTk[$pid] ?? 0) + 1; $prodQty[$pid] = ($prodQty[$pid] ?? 0) + $q; }
        }
        $first = $tickets[$ids[0]]; $last = $tickets[$ids[$n - 1]];
        $spanDias = max(1, ($last['ts'] - $first['ts']) / 86400);
        if ($visitas < 2) return null; // una sola visita no es un patrón
        $cv = $this->cv($gaps);
        $irregular = $cv > 0.7;
        // Ritmo: mediana si es regular; si es irregular, el promedio real (días del período / visitas)
        // para no declarar "cada 3 días" a alguien que viene en rachas.
        $cad = $gaps ? max(1, (int) round($irregular ? $spanDias / max(1, $visitas - 1) : $this->mediana($gaps))) : null;
        $diasSin = (int) Carbon::createFromTimestamp($last['ts'])->startOfDay()->diffInDays($hoy, true);
        $esperada = $cad ? Carbon::createFromTimestamp($last['ts'])->addDays($cad) : null;
        $atraso = $esperada ? (int) $hoy->diffInDays($esperada, false) * -1 : 0; // positivo = ya se pasó
        if ($cad === null) $estado = 'activo';
        elseif ($atraso > max(45, 3 * $cad)) $estado = 'perdido';
        elseif ($atraso > max(5, (int) round(($irregular ? 1.0 : 0.5) * $cad))) $estado = 'perdiendo';
        elseif ($atraso >= -7) $estado = 'por_vencer';
        else $estado = 'activo';

        // Productos habituales (ordenados por presencia en los tickets).
        arsort($prodTk);
        $prods = []; $tipoTrat = 'desconocido'; $condicion = null; $rank = ['cronico' => 4, 'recurrente' => 3, 'desconocido' => 2, 'agudo' => 1, 'ocasional' => 0];
        $soloTratamientos = array_filter($prodTk, fn ($k, $pid) => ! ($productos[$pid]['servicio'] ?? false), ARRAY_FILTER_USE_BOTH) ?: $prodTk;
        foreach (array_slice($soloTratamientos, 0, 6, true) as $pid => $k) {
            $c = $clasif[$pid] ?? null;
            $pct = (int) round($k / $n * 100);
            // Habitual = está en al menos el 30% de sus compras y se repitió (≥2). Una pila o un
            // antigripal comprados una vez no son "su tratamiento".
            $habitual = $k >= 2 && $pct >= 30;
            $prods[] = ['product_id' => $pid, 'nombre' => $productos[$pid]['nombre'] ?? ('#' . $pid), 'compras' => $k, 'pct' => $pct, 'unidades' => round($prodQty[$pid], 1),
                'tipo' => $c['tipo'] ?? 'desconocido', 'condicion' => $c['condicion'] ?? null, 'habitual' => $habitual];
            // La condición del perfil solo sale de un producto habitual crónico o recurrente:
            // un producto agudo (migraña, gripe) comprado a veces no es un diagnóstico.
            if ($habitual && in_array($c['tipo'] ?? '', ['cronico', 'recurrente'], true) && ($rank[$c['tipo']] ?? 0) > ($rank[$tipoTrat] ?? 0)) { $tipoTrat = $c['tipo']; $condicion = $c['condicion'] ?? null; }
        }
        // Orden: habituales primero (crónico > recurrente > resto), luego por compras.
        usort($prods, fn ($a, $b) => [$b['habitual'] ? 1 : 0, ($rank[$b['tipo']] ?? 0), $b['compras']] <=> [$a['habitual'] ? 1 : 0, ($rank[$a['tipo']] ?? 0), $a['compras']]);
        $principal = ($prods[0]['habitual'] ?? false) ? $prods[0] : null;
        if ($principal === null) $tipoTrat = 'variado'; // compra de todo un poco: es un cliente frecuente, no un paciente en tratamiento
        elseif ($tipoTrat === 'desconocido') $tipoTrat = $principal['tipo'];

        // Crédito: documentos ligados a sus ventas (sirve también sin customer_id) o a su ficha de cliente.
        $docsCred = []; $cidCliente = $first['customer_id'] ?? null;
        foreach ($ids as $sid) if (isset($this->creditoPorVenta[$sid])) $docsCred[$this->creditoPorVenta[$sid]['id']] = $this->creditoPorVenta[$sid];
        if ($cidCliente) foreach ($this->creditoPorCliente[$cidCliente] ?? [] as $d) $docsCred[$d['id']] = $d;
        $credito = null;
        if ($docsCred) {
            $saldo = 0.0; $venc = 0.0; $montoTotal = 0.0; $ultVenc = null;
            foreach ($docsCred as $d) { $saldo += $d['saldo']; $montoTotal += $d['monto']; if ($d['vencido']) { $venc += $d['saldo']; if ($ultVenc === null || $d['due_date'] < $ultVenc) $ultVenc = $d['due_date']; } }
            $credito = ['documentos' => count($docsCred), 'monto_total' => round($montoTotal, 2), 'saldo' => round($saldo, 2), 'vencido' => round($venc, 2), 'vencido_desde' => $ultVenc, 'pct_compras_credito' => (int) round(count(array_filter($ids, fn ($sid) => isset($this->creditoPorVenta[$sid]))) / $n * 100)];
        }

        arsort($pagos);
        $conf = $tipo === 'identificado' ? 100 : (int) round(100 * max(0.3, min(0.95, 0.35 + 0.08 * min($n, 6) - 0.45 * $cv + ($prods[0]['pct'] >= 80 ? 0.1 : 0))));
        $mensual = $total / max(1, $spanDias / 30);
        $acc = $this->accion($estado, $tipo, $principal, $clasif, $cad, $tipoTrat);
        if ($credito && $credito['vencido'] > 0 && in_array($estado, ['perdiendo', 'perdido'], true)) {
            $acc = 'Tiene S/ ' . number_format($credito['vencido'], 2) . ' de crédito vencido: es probable que dejó de venir por la deuda. Llamar para un acuerdo de pago (abonos pequeños) y, con el acuerdo, retomar la venta de ' . ($principal ? $this->nombreCorto($principal['nombre']) : 'sus productos habituales') . '.';
        } elseif ($credito && $credito['saldo'] > 0) {
            $acc .= ' Tiene S/ ' . number_format($credito['saldo'], 2) . ' de crédito pendiente al día: recordárselo con tacto al contactarlo.';
        }

        return [
            'tipo' => $tipo, 'estado' => $estado, 'compras' => $n, 'visitas' => $visitas, 'total' => round($total, 2), 'ticket_promedio' => round($total / $n, 2),
            'valor_mensual' => round($mensual, 2), 'cadencia_dias' => $cad, 'regularidad_pct' => $gaps ? (int) round(max(0, 1 - $cv) * 100) : null,
            'primera_compra' => $first['fecha'], 'ultima_compra' => $last['fecha'], 'dias_sin_comprar' => $diasSin,
            'proxima_esperada' => $esperada ? $esperada->toDateString() : null, 'dias_atraso' => (int) $atraso,
            'productos' => $prods, 'principal' => $principal, 'tipo_tratamiento' => $tipoTrat, 'condicion' => $condicion, 'credito' => $credito,
            'pago_habitual' => array_key_first($pagos), 'hora_habitual' => (int) round(array_sum($horas) / count($horas)),
            'confianza_pct' => $conf, 'accion' => $acc,
            'margen_pct' => ($costoPerfil = array_sum(array_map(fn ($sid) => (float) ($tickets[$sid]['costo'] ?? 0), $ids))) > 0 && $total > 0 ? (int) round(max(5, min(90, (1 - $costoPerfil / $total) * 100))) : null,
            'tickets' => array_map(fn ($sid) => ['id' => $sid, 'fecha' => $tickets[$sid]['fecha'], 'hora' => $tickets[$sid]['hora'], 'total' => round($tickets[$sid]['total'], 2), 'pago' => $tickets[$sid]['pago'], 'product_ids' => array_map('intval', array_keys($tickets[$sid]['items'])), 'credito' => isset($this->creditoPorVenta[$sid]) ? ['saldo' => $this->creditoPorVenta[$sid]['saldo'], 'vencido' => $this->creditoPorVenta[$sid]['vencido']] : null,
                'productos' => array_map(fn ($pid, $q) => $this->nombreCorto($productos[$pid]['nombre'] ?? ('#' . $pid)) . ' ×' . rtrim(rtrim(number_format($q, 2, '.', ''), '0'), '.'), array_keys($tickets[$sid]['items']), $tickets[$sid]['items'])], $ids),
        ];
    }

    private function accion(string $estado, string $tipo, ?array $prod, array $clasif, ?int $cad, string $tipoTrat = ''): string
    {
        if ($tipoTrat === 'variado') {
            if ($estado === 'perdiendo') return $tipo === 'identificado' ? 'Cliente frecuente de compras variadas que dejó de venir: escribirle por WhatsApp con la promoción vigente y preguntarle si le falta algo.' : 'Comprador frecuente sin producto fijo que dejó de venir; reforzar promociones visibles en mostrador.';
            if ($estado === 'perdido') return 'Cliente frecuente que ya no viene: incluirlo en la próxima campaña masiva.';
            return $tipo === 'identificado' ? 'Cliente frecuente de compras variadas: ofrecerle registrarse para promociones y puntos.' : 'Comprador frecuente de compras variadas.';
        }
        $nombre = $prod ? $this->nombreCorto($prod['nombre']) : 'su tratamiento';
        $msg = $prod ? ($clasif[$prod['product_id']]['mensaje'] ?? null) : null;
        if ($estado === 'perdiendo') {
            if ($tipo === 'identificado') return 'Contactar esta semana por WhatsApp: ' . ($msg ?: "recordarle que le toca {$nombre} y ofrecerle reservarlo o llevárselo a casa.");
            return "Recordatorio en mostrador: si alguien pide {$nombre}, preguntar si es su compra habitual y ofrecerle apuntarse (DNI o celular) para avisarle la próxima vez.";
        }
        if ($estado === 'por_vencer') {
            return $tipo === 'identificado'
                ? 'Le toca en los próximos días: adelantar el aviso y confirmar que hay stock de ' . $nombre . '.'
                : 'Asegurar stock de ' . $nombre . ' esta semana: hay un comprador habitual que debería volver.';
        }
        if ($estado === 'perdido') return $tipo === 'identificado' ? 'Incluir solo en campañas masivas (WhatsApp) con una oferta concreta de ' . $nombre . '.' : 'Patrón interrumpido hace tiempo; revisar si el producto sigue disponible o subió de precio.';
        return $cad ? "Mantener stock de {$nombre}; vuelve cada {$cad} días." : "Mantener stock de {$nombre}.";
    }

    /** Vista por producto: cuántos perfiles dependen de él y en qué estado están. */
    private function tratamientos(array $perfiles, array $productos, array $clasif, array $tkProd): array
    {
        $agg = [];
        foreach ($perfiles as $p) {
            // Solo los productos habituales del perfil (≥30% de sus compras y repetidos).
            foreach ($p['productos'] as $pr) {
                if (empty($pr['habitual'])) continue;
                $pid = $pr['product_id'];
                if ($productos[$pid]['servicio'] ?? false) continue;
                if (! isset($agg[$pid])) $agg[$pid] = ['product_id' => $pid, 'nombre' => $pr['nombre'], 'perfiles' => 0, 'identificados' => 0, 'anonimos' => 0, 'activos' => 0, 'por_vencer' => 0, 'perdiendo' => 0, 'perdidos' => 0, 'valor_mensual' => 0.0, 'valor_perdiendo' => 0.0, 'cadencias' => []];
                $a =& $agg[$pid];
                $a['perfiles']++; $a[$p['tipo'] === 'identificado' ? 'identificados' : 'anonimos']++;
                $a[['activo' => 'activos', 'por_vencer' => 'por_vencer', 'perdiendo' => 'perdiendo', 'perdido' => 'perdidos'][$p['estado']]]++;
                $a['valor_mensual'] += $p['valor_mensual'];
                if ($p['estado'] === 'perdiendo') $a['valor_perdiendo'] += $p['valor_mensual'];
                if ($p['cadencia_dias']) $a['cadencias'][] = $p['cadencia_dias'];
                unset($a);
            }
        }
        $out = [];
        foreach ($agg as $pid => $a) {
            $c = $clasif[$pid] ?? [];
            $vivos = $a['activos'] + $a['por_vencer'] + $a['perdiendo'];
            $out[] = [
                'product_id' => $pid, 'nombre' => $a['nombre'], 'tipo' => $c['tipo'] ?? 'desconocido', 'condicion' => $c['condicion'] ?? null, 'ciclo_esperado_dias' => $c['ciclo_dias'] ?? null, 'mensaje' => $c['mensaje'] ?? null,
                'perfiles' => $a['perfiles'], 'identificados' => $a['identificados'], 'anonimos' => $a['anonimos'],
                'activos' => $a['activos'], 'por_vencer' => $a['por_vencer'], 'perdiendo' => $a['perdiendo'], 'perdidos' => $a['perdidos'],
                'retencion_pct' => $a['perfiles'] ? (int) round(($a['activos'] + $a['por_vencer']) / $a['perfiles'] * 100) : 0,
                'cadencia_dias' => $a['cadencias'] ? (int) round($this->mediana($a['cadencias'])) : null,
                'valor_mensual' => round($a['valor_mensual'], 2), 'valor_perdiendo' => round($a['valor_perdiendo'], 2),
                'tickets_periodo' => $tkProd[$pid] ?? 0,
            ];
        }
        usort($out, fn ($x, $y) => [$y['perdiendo'], $y['valor_mensual']] <=> [$x['perdiendo'], $x['valor_mensual']]);
        return $out;
    }

    // ── Clasificación de productos (Gemini + heurística) ────────────────────────

    /**
     * @return array pid => ['tipo','condicion','ciclo_dias','mensaje','fuente']
     *
     * Orden de fuentes: catálogo de crónicos (heurística) → clasificación IA
     * GUARDADA (tabla; y la caché de 30 días del formato anterior) → heurística.
     * Gemini solo entra si $iaPermitida (corrida nocturna) y solo para lo que
     * no está guardado; en una petición HTTP nunca.
     */
    private function clasificarProductos(int $cid, array $pids, array $productos): array
    {
        $out = [];
        $pendientes = [];
        foreach ($pids as $pid) {
            $h = $this->heuristica($productos[$pid]);
            $out[$pid] = $h;
            if ($h['fuente'] !== 'catalogo') $pendientes[] = $pid;
        }
        if (! $pendientes) return $out;

        $hash = fn ($pid) => md5($productos[$pid]['nombre']);
        $guardadas = $this->clasificacionGuardada($cid, array_map($hash, $pendientes));
        $faltan = [];
        foreach ($pendientes as $pid) {
            $h = $hash($pid);
            if (isset($guardadas[$h])) { $out[$pid] = $guardadas[$h] + ['fuente' => 'ia']; continue; }
            $c = Cache::get("pp:clasif:{$cid}:{$h}");
            if (is_array($c)) {
                $out[$pid] = $c + ['fuente' => 'ia'];
                // De noche, lo que solo vivía en la caché de 30 días pasa a la tabla.
                if ($this->iaPermitida) $this->guardarClasificacion($cid, $h, $productos[$pid]['nombre'], $c);
                continue;
            }
            $faltan[] = $pid;
        }
        $this->informeIa['pendientes'] = count($faltan);
        if (! $faltan || ! $this->iaPermitida || (string) env('GEMINI_API_KEY', '') === '') return $out;

        // Corrida nocturna: TODOS los lotes de 40 que hagan falta, con una
        // pausa entre ellos por el límite de peticiones por minuto. El primer
        // lote fallido corta la corrida y deja el motivo guardado.
        foreach (array_chunk($faltan, 40) as $i => $lote) {
            if ($i > 0 && $this->pausaLotesIa > 0) usleep((int) ($this->pausaLotesIa * 1000000));
            $data = array_map(fn ($pid) => ['id' => $pid, 'producto' => mb_substr($productos[$pid]['nombre'], 0, 90), 'principio_activo' => $productos[$pid]['principio'] ?: null], $lote);
            $res = $this->narrateJson(
                'farmacéutico peruano experto en dispensación',
                $data,
                'Clasifica cada producto por su patrón de compra esperado. Devuelve un array JSON de objetos {"id":<id>,"tipo":"cronico"|"recurrente"|"agudo"|"ocasional","condicion":"<condición o uso en 2-4 palabras>","ciclo_dias":<días típicos entre recompras o null>,"mensaje":"<recordatorio breve y amable para WhatsApp al paciente, máx 20 palabras, sin nombre>"}. "cronico" = tratamiento continuo (hipertensión, diabetes, tiroides, anticoncepción, salud mental, etc.); "recurrente" = se repone con regularidad sin ser enfermedad crónica (pañales, leche, suplementos, insumos de diabetes); "agudo" = malestar puntual (antigripales, analgésicos, antibióticos); "ocasional" = todo lo demás.',
                8192
            );
            if (! is_array($res)) {
                $this->registrarFalloIa($cid, $this->geminiFallos ? implode(' | ', $this->geminiFallos) : 'sin respuesta', count($lote));
                break;
            }
            $lista = isset($res[0]) ? $res : ($res['productos'] ?? $res['items'] ?? array_values($res));
            foreach ($lista as $row) {
                if (! is_array($row) || ! isset($row['id'])) continue;
                $pid = (int) $row['id'];
                if (! isset($productos[$pid])) continue;
                $tipo = in_array($row['tipo'] ?? '', ['cronico', 'recurrente', 'agudo', 'ocasional'], true) ? $row['tipo'] : 'desconocido';
                $c = ['tipo' => $tipo, 'condicion' => isset($row['condicion']) ? mb_substr((string) $row['condicion'], 0, 60) : null,
                    'ciclo_dias' => isset($row['ciclo_dias']) && is_numeric($row['ciclo_dias']) ? (int) $row['ciclo_dias'] : null,
                    'mensaje' => isset($row['mensaje']) ? mb_substr((string) $row['mensaje'], 0, 200) : null];
                $this->guardarClasificacion($cid, $hash($pid), $productos[$pid]['nombre'], $c);
                $out[$pid] = $c + ['fuente' => 'ia'];
                $this->informeIa['clasificados']++;
                $this->informeIa['pendientes'] = max(0, $this->informeIa['pendientes'] - 1);
            }
        }
        return $out;
    }

    /** Clasificación IA persistida, por hash del nombre: hash => ['tipo','condicion','ciclo_dias','mensaje']. */
    private function clasificacionGuardada(int $cid, array $hashes): array
    {
        if (! $hashes || ! $this->hayTablaClasif()) return [];
        $out = [];
        foreach (array_chunk(array_values(array_unique($hashes)), 500) as $chunk) {
            foreach (DB::table(self::TABLA_CLASIF)->where('company_id', $cid)->whereIn('clave', $chunk)
                ->get(['clave', 'tipo', 'condicion', 'ciclo_dias', 'mensaje']) as $r) {
                $out[$r->clave] = ['tipo' => (string) $r->tipo, 'condicion' => $r->condicion !== null ? (string) $r->condicion : null,
                    'ciclo_dias' => $r->ciclo_dias !== null ? (int) $r->ciclo_dias : null, 'mensaje' => $r->mensaje !== null ? (string) $r->mensaje : null];
            }
        }
        return $out;
    }

    /** Persiste una clasificación. Sin la tabla (migración pendiente) cae a la caché de 30 días de antes. */
    private function guardarClasificacion(int $cid, string $hash, string $nombre, array $c): void
    {
        if (! $this->hayTablaClasif()) { Cache::put("pp:clasif:{$cid}:{$hash}", $c, self::CLASS_TTL); return; }
        $ahora = now();
        DB::table(self::TABLA_CLASIF)->upsert([[
            'company_id' => $cid, 'clave' => $hash, 'nombre' => mb_substr($nombre, 0, 255),
            'tipo' => $c['tipo'], 'condicion' => $c['condicion'], 'ciclo_dias' => $c['ciclo_dias'], 'mensaje' => $c['mensaje'],
            'fuente' => 'ia', 'created_at' => $ahora, 'updated_at' => $ahora,
        ]], ['company_id', 'clave'], ['nombre', 'tipo', 'condicion', 'ciclo_dias', 'mensaje', 'fuente', 'updated_at']);
    }

    private ?bool $hayTablaClasif = null;
    private function hayTablaClasif(): bool
    {
        return $this->hayTablaClasif ??= Schema::hasTable(self::TABLA_CLASIF);
    }

    /** Gemini falló: al log con el motivo completo, y no se reintenta hasta la noche siguiente. */
    private function registrarFalloIa(int $cid, string $motivo, int $lote): void
    {
        $motivo = mb_substr($motivo, 0, 1500);
        $this->informeIa['fallo'] = $motivo;
        $this->iaPermitida = false; // ni el resto de lotes ni otros meses de esta corrida
        Cache::put($this->claveFalloIa($cid), ['motivo' => $motivo, 'fecha' => now('America/Lima')->format('Y-m-d H:i'), 'lote' => $lote], self::FALLO_IA_TTL);
        \Illuminate\Support\Facades\Log::warning("PurchaseProfiles c{$cid}: clasificación IA falló (lote de {$lote}); no se reintenta hasta la próxima noche. Motivo: {$motivo}");
    }

    private function heuristica(array $prod): array
    {
        $n = mb_strtolower($prod['nombre'] . ' ' . ($prod['principio'] ?? ''));
        foreach (self::CRONICOS as $kw => $cond) {
            if (mb_strpos($n, $kw) !== false) {
                $recurrente = in_array($cond, ['Cuidado del adulto / bebé', 'Nutrición', 'Suplemento', 'Insumos para diabetes'], true);
                return ['tipo' => $recurrente ? 'recurrente' : 'cronico', 'condicion' => $cond, 'ciclo_dias' => 30, 'mensaje' => null, 'fuente' => 'catalogo'];
            }
        }
        if (preg_match('/antigripal|gripa|panadol|paracetamol|ibuprofeno|naproxeno|amoxicilina|azitromicina|migra|dolor|tos|jarabe|antiacid|sal de andrews|resfr/i', $n)) {
            return ['tipo' => 'agudo', 'condicion' => 'Malestar puntual', 'ciclo_dias' => null, 'mensaje' => null, 'fuente' => 'heuristica'];
        }
        return ['tipo' => 'desconocido', 'condicion' => ($prod['patologia'] ?? '') !== '' ? mb_convert_case(mb_strtolower($prod['patologia']), MB_CASE_TITLE, 'UTF-8') : null, 'ciclo_dias' => null, 'mensaje' => null, 'fuente' => 'heuristica'];
    }

    // ── Lectura IA del resumen ──────────────────────────────────────────────────

    /**
     * Lectura del resumen. La redacción IA la deja escrita la corrida nocturna
     * (LECTURA_TTL); una petición HTTP solo la LEE y, si no está, usa la
     * redacción fija con las cifras actuales — nunca llama a Gemini.
     */
    private function lectura(array $data, ?int $cid = null): string
    {
        $r = $data['resumen'];
        $k = $r['kpis'] ?? [];
        if (! ($r['disponible'] ?? false) || empty($k)) return 'Todavía no hay ventas suficientes en el período para armar perfiles.';
        $cid = $cid ?? $this->companyId(); $months = $r['periodo']['meses'];
        $key = "pp:lectura:" . self::VERSION . ":{$cid}:{$months}";
        $txt = Cache::get($key);
        if (is_string($txt) && $txt !== '') return $txt;
        $txt = null;
        if ($this->iaPermitida) {
            $agg = ['kpis' => array_intersect_key($k, array_flip(['perfiles', 'perfiles_identificados', 'perfiles_anonimos', 'perdiendo', 'valor_mensual_perdiendo', 'por_vencer', 'activos', 'perdidos', 'perfiles_con_credito', 'credito_saldo', 'credito_vencido', 'perdiendo_con_deuda', 'credito_vencido_perdiendo', 'tickets_analizados'])), 'estados' => $r['estados'], 'top_tratamientos_perdiendo' => array_map(fn ($t) => ['tratamiento' => $this->nombreCorto($t['nombre']), 'condicion' => $t['condicion'], 'perfiles' => $t['perfiles'], 'perdiendo' => $t['perdiendo'], 'valor_mensual_perdiendo' => $t['valor_perdiendo']], array_slice($r['top_fuga'], 0, 5))];
            $txt = $this->narrate('asesor comercial de una perfumería peruana', $agg,
                'explica en 3 o 4 frases qué perfiles de compra se detectaron, cuánta venta mensual está en juego con los que están perdiendo fidelización, qué productos concentran esa fuga y una acción concreta para esta semana. Ojo: solo los perfiles identificados (kpis.perfiles_identificados) tienen contacto; los clientes probables son anónimos y la acción con ellos es en el mostrador (preguntar, apuntarlos, asegurar stock), nunca llamarlos. Si hay perfiles perdiendo con crédito vencido (perdiendo_con_deuda), dilo: suelen dejar de venir por la deuda y la salida es un acuerdo de pago.', 360);
            if ($txt) { Cache::put($key, $txt, self::LECTURA_TTL); return $txt; }
        }
        return sprintf('Se detectaron %d perfiles de compra (%d identificados y %d clientes probables sin documento) sobre %s tickets. %d perfiles ya se pasaron de su ritmo de recompra: S/ %s al mes en juego. %s',
            $k['perfiles'], $k['perfiles_identificados'], $k['perfiles_anonimos'], number_format($k['tickets_analizados']), $k['perdiendo'], number_format($k['valor_mensual_perdiendo'], 2),
            $r['top_fuga'] ? 'La fuga se concentra en ' . $this->nombreCorto($r['top_fuga'][0]['nombre']) . ': revisa stock y precio, y avisa a los identificados por WhatsApp.' : '');
    }

    // ── Capa predictiva por perfil ──────────────────────────────────────────────
    //
    // Todo es explicable y se calcula al abrir el perfil a partir de sus visitas
    // y de la cartera (caché del build):
    //  · Retorno: los días entre visitas se modelan como log-normal (ajuste del
    //    propio perfil, encogido hacia su cohorte cuando hay pocas visitas). La
    //    curva es la probabilidad condicional de volver antes del día t dado que
    //    ya pasaron d días, mezclada con una probabilidad de abandono que crece
    //    con el silencio. La banda sale de la incertidumbre de la media (±1 EE).
    //  · Punto de quiebre: CUSUM sobre los intervalos (incluido el actual, aún
    //    abierto) frente al ritmo de referencia.
    //  · Próxima canasta: frecuencia suavizada por producto con más peso a las
    //    últimas visitas; ticket esperado = cuartiles de sus visitas.
    //  · Valor: esperado 90 d y 6 m = valor mensual × (1 − P abandono);
    //    en riesgo = esperado × P abandono. Percentiles y pares de la cartera.
    //  · Decisión: contrafactual con tasas de respuesta TÍPICAS (no medidas aún
    //    en esta botica) y margen del perfil; se elige la de mayor margen.

    private function prediccion(array $p, array $cartera): array
    {
        $hoy = Carbon::today();
        $tickets = $p['tickets'] ?? [];
        // Visitas = días distintos.
        $porDia = [];
        foreach ($tickets as $t) { $d = $t['fecha']; if (! isset($porDia[$d])) $porDia[$d] = ['fecha' => $d, 'total' => 0.0, 'hora' => (int) $t['hora'], 'pago' => $t['pago'], 'product_ids' => []]; $porDia[$d]['total'] += (float) $t['total']; $porDia[$d]['product_ids'] = array_values(array_unique(array_merge($porDia[$d]['product_ids'], $t['product_ids'] ?? []))); }
        ksort($porDia); $visitas = array_values($porDia); $nv = count($visitas);
        $gaps = [];
        for ($i = 1; $i < $nv; $i++) $gaps[] = max(1, (int) Carbon::parse($visitas[$i - 1]['fecha'])->diffInDays(Carbon::parse($visitas[$i]['fecha']), true));
        $dSin = (int) ($p['dias_sin_comprar'] ?? 0);
        $cad = max(1, (int) ($p['cadencia_dias'] ?? ($gaps ? $this->mediana($gaps) : 30)));

        // Cohorte: mismo tipo de patrón (o toda la cartera).
        $tipoTrat = $p['tipo_tratamiento'] ?? 'desconocido';
        $pares = array_values(array_filter($cartera, fn ($x) => $x['id'] !== $p['id'] && ($x['tipo_tratamiento'] ?? '') === $tipoTrat && ! empty($x['cadencia_dias'])));
        if (count($pares) < 8) $pares = array_values(array_filter($cartera, fn ($x) => $x['id'] !== $p['id'] && ! empty($x['cadencia_dias'])));
        $cadPares = array_map(fn ($x) => (float) $x['cadencia_dias'], $pares);
        $mu0 = $cadPares ? log(max(1, $this->mediana($cadPares))) : log($cad);
        $churnPares = $pares ? count(array_filter($pares, fn ($x) => $x['estado'] === 'perdido')) / count($pares) : 0.3;
        $churnPares = max(0.05, min(0.8, $churnPares));

        // Log-normal con encogimiento bayesiano (k = 3 visitas de prior).
        $logs = array_map(fn ($g) => log($g), $gaps);
        $ng = count($logs); $k = 3;
        $muObs = $ng ? array_sum($logs) / $ng : $mu0;
        $mu = ($ng * $muObs + $k * $mu0) / ($ng + $k);
        $var = 0.0; foreach ($logs as $l) $var += ($l - $muObs) ** 2;
        $sigma = max(0.35, min(1.2, $ng > 1 ? sqrt($var / ($ng - 1)) : 0.7));
        $sigma = ($ng * $sigma + $k * 0.6) / ($ng + $k);
        $se = $sigma / sqrt(max(1, $ng + $k));
        // Cola pesada: 80% vuelve a su ritmo, 20% hace una pausa larga (×3, más dispersa).
        // Sin esto, tras un silencio largo el modelo daba por perdido a casi cualquiera.
        $F = fn ($t, $m) => $t <= 0 ? 0.0 : 0.8 * $this->phi((log($t) - $m) / $sigma) + 0.2 * $this->phi((log($t) - $m - 1.1) / max(0.8, $sigma));
        $S0 = 1 - $F($dSin, $mu);
        // Abandono a posteriori: prior de la cohorte, actualizado con el silencio observado.
        // Prior por ciclo: la fracción de 'perdidos' de la cohorte se acumuló a lo largo de
        // varios ciclos; la probabilidad de abandonar en el PRÓXIMO ciclo es menor.
        $pc0 = max(0.05, min(0.5, $churnPares * 0.35));
        $pChurn = $pc0 / ($pc0 + (1 - $pc0) * max(1e-6, $S0));
        $pChurn = max(0.03, min(0.9, $pChurn));
        $curva = []; $p7 = $p14 = $p30 = 0.0;
        $cond = function ($t, $m) use ($F, $dSin) { $s0 = 1 - $F($dSin, $m); return $s0 <= 1e-6 ? 1.0 : max(0.0, min(1.0, ($F($dSin + $t, $m) - $F($dSin, $m)) / $s0)); };
        for ($t = 0; $t <= 30; $t++) {
            $pr = (1 - $pChurn) * $cond($t, $mu);
            $lo = (1 - min(0.9, $pChurn + 0.08)) * $cond($t, $mu + $se);
            $hi = (1 - max(0.03, $pChurn - 0.08)) * $cond($t, $mu - $se);
            $curva[] = ['dia' => $t, 'fecha' => $hoy->copy()->addDays($t)->toDateString(), 'p' => round($pr * 100), 'low' => round(min($lo, $pr) * 100), 'high' => round(max($hi, $pr) * 100)];
            if ($t === 7) $p7 = $pr; if ($t === 14) $p14 = $pr; if ($t === 30) $p30 = $pr;
        }
        // Ventana más probable: cuartiles de la distribución condicional (sin abandono).
        $q = function ($pct) use ($cond, $mu) { for ($t = 0; $t <= 120; $t++) if ($cond($t, $mu) >= $pct) return $t; return 120; };
        $ventana = [$hoy->copy()->addDays($q(0.25))->toDateString(), $hoy->copy()->addDays($q(0.75))->toDateString()];
        $retornoEsperadoDias = $q(0.5);

        // Punto de quiebre (CUSUM sobre log-intervalos, incluido el abierto).
        $cambio = ['detectado' => false];
        $serie = $logs; $abierto = null;
        if ($dSin > $cad) { $serie[] = log($dSin); $abierto = $dSin; }
        if (count($serie) >= 3) {
            $base = array_slice($serie, 0, max(2, (int) floor(count($serie) * 0.6)));
            $mb = array_sum($base) / count($base); $vb = 0.0; foreach ($base as $l) $vb += ($l - $mb) ** 2; $sb = max(0.2, sqrt($vb / max(1, count($base) - 1)));
            $cusum = 0.0; $idx = null;
            $ultimo = count($serie) - 1;
            foreach ($serie as $i => $l) { $cusum = max(0, $cusum + ($l - $mb) / $sb - 0.5); if ($idx === null && ($cusum > 2.0 || ($i === $ultimo && $abierto && $cusum > 1.4))) $idx = $i; }
            if ($idx !== null) {
                $fechaCambio = $idx < count($gaps) ? $visitas[$idx]['fecha'] : $visitas[$nv - 1]['fecha'];
                $ratio = exp($serie[count($serie) - 1] - $mb);
                $cambio = ['detectado' => true, 'fecha' => $fechaCambio, 'tipo' => 'espaciamiento', 'ratio' => round($ratio, 1),
                    'descripcion' => ((($p['regularidad_pct'] ?? 50) < 30) ? 'Venía en promedio cada ' . round(exp($mb)) . ' días (con rachas); ' : 'Compraba cada ' . round(exp($mb)) . ' días con poca variación; ') . 'desde el ' . Carbon::parse($fechaCambio)->format('d/m') . ' los intervalos son ' . round($ratio, 1) . '× más largos' . ($abierto ? ' (el actual lleva ' . $abierto . ' días)' : '') . '.'];
            }
        }
        // ¿Es una pausa normal? Probabilidad de observar un silencio ≥ dSin con su ritmo.
        $pausaNormal = round(max(0, 1 - $F($dSin, $mu)) * 100);

        // Visitas atípicas.
        $totales = array_map(fn ($v) => $v['total'], $visitas); sort($totales);
        $medT = $this->mediana($totales);
        $horas = array_map(fn ($v) => $v['hora'], $visitas); $hHab = (int) round(array_sum($horas) / max(1, count($horas)));
        $pagos = array_count_values(array_map(fn ($v) => $v['pago'] ?: '—', $visitas)); arsort($pagos); $pagoHab = array_key_first($pagos);
        $vistos = []; $atipicas = []; $nAtip = 0;
        foreach ($visitas as $i => $v) {
            $razones = [];
            if ($medT > 0 && $v['total'] > $medT * 1.8) $razones[] = 'ticket ' . round(($v['total'] / $medT - 1) * 100) . '% mayor que su mediana';
            if ($medT > 0 && $v['total'] < $medT * 0.3) $razones[] = 'ticket muy por debajo de su mediana';
            $nuevos = $i === 0 ? 0 : count(array_diff($v['product_ids'], $vistos));
            if ($i > 0 && $nuevos >= 3) $razones[] = $nuevos . ' productos que nunca había llevado';
            if (abs($v['hora'] - $hHab) >= 5) $razones[] = 'fuera de su horario habitual (' . $hHab . 'h)';
            if (($v['pago'] ?: '—') !== $pagoHab && count($pagos) > 1 && $i > 0) $razones[] = 'pagó con ' . ($v['pago'] ?: 'otro medio') . ' en vez de ' . $pagoHab;
            $vistos = array_values(array_unique(array_merge($vistos, $v['product_ids'])));
            if (count($razones) >= 2) { $nAtip++; $atipicas[] = ['fecha' => $v['fecha'], 'razones' => $razones]; }
        }

        // Consistencia del perfil (¿una sola persona?).
        $principalId = $p['principal']['product_id'] ?? null;
        $consProd = $principalId ? count(array_filter($visitas, fn ($v) => in_array($principalId, $v['product_ids'], true))) / max(1, $nv) : (($p['productos'][0]['pct'] ?? 50) / 100);
        $consHora = count(array_filter($visitas, fn ($v) => abs($v['hora'] - $hHab) <= 2)) / max(1, $nv);
        $consPago = ($pagos[$pagoHab] ?? 0) / max(1, $nv);
        $consPer = max(0, min(1, ($p['regularidad_pct'] ?? 50) / 100));
        $consistencia = ['productos' => (int) round($consProd * 100), 'horario' => (int) round($consHora * 100), 'pago' => (int) round($consPago * 100), 'periodicidad' => (int) round($consPer * 100)];
        $mezcla = $p['tipo'] === 'anonimo' && ($consPago < 0.6 || $consHora < 0.55 || $nAtip >= 2);
        $evidencia = $nv >= 10 ? 'alta' : ($nv >= 5 ? 'media' : 'baja');
        $confTemporal = (int) round(max(15, min(95, 100 * (1 - $sigma / 1.4) * min(1, ($ng + 1) / 6))));

        // Próxima canasta (frecuencia suavizada, últimas 3 visitas pesan doble).
        $peso = []; $tot = 0.0;
        foreach ($visitas as $i => $v) { $w = $i >= $nv - 3 ? 2.0 : 1.0; $tot += $w; foreach (array_unique($v['product_ids']) as $pid) $peso[$pid] = ($peso[$pid] ?? 0) + $w; }
        $nombres = []; foreach ($p['productos'] as $pr) $nombres[$pr['product_id']] = $pr['nombre'];
        $canasta = [];
        foreach ($peso as $pid => $w) { if (! isset($nombres[$pid])) continue; $canasta[] = ['product_id' => $pid, 'nombre' => $this->nombreCorto($nombres[$pid]), 'p' => (int) round(($w + 0.5) / ($tot + 1) * 100)]; }
        usort($canasta, fn ($a, $b) => $b['p'] <=> $a['p']); $canasta = array_slice($canasta, 0, 6);
        $n = count($totales);
        $q25 = $n ? $totales[(int) floor(($n - 1) * 0.25)] : 0; $q75 = $n ? $totales[(int) ceil(($n - 1) * 0.75)] : 0;
        $pReposicion = $canasta ? min(0.98, $canasta[0]['p'] / 100) : 0.5;
        $pVolver = $p30;
        $captura = $pReposicion * $pVolver;

        // Valor.
        $vm = (float) ($p['valor_mensual'] ?? 0);
        $esp90 = $vm * 3 * (1 - $pChurn); $var90 = $vm * 3 * $pChurn;
        $esp6m = $vm * 6 * (1 - $pChurn);
        $spread = $medT > 0 ? max(0.15, min(0.6, ($q75 - $q25) / (2 * $medT))) : 0.3;
        $valores = array_map(fn ($x) => (float) $x['valor_mensual'], $cartera); sort($valores);
        $pctValor = $valores ? (int) round(count(array_filter($valores, fn ($x) => $x < $vm)) / count($valores) * 100) : null;
        $cadsAll = array_map(fn ($x) => (float) ($x['cadencia_dias'] ?? 0), array_filter($cartera, fn ($x) => ! empty($x['cadencia_dias']))); sort($cadsAll);
        $pctFrecuencia = $cadsAll ? (int) round(count(array_filter($cadsAll, fn ($x) => $x > $cad)) / count($cadsAll) * 100) : null;
        $ticketPares = $pares ? $this->mediana(array_map(fn ($x) => (float) $x['ticket_promedio'], $pares)) : null;
        $paresInfo = ['n' => count($pares), 'cadencia_mediana' => $cadPares ? (int) round($this->mediana($cadPares)) : null, 'abandono_pct' => (int) round($churnPares * 100), 'ticket_mediano' => $ticketPares !== null ? round($ticketPares, 2) : null, 'riesgo_relativo' => $churnPares > 0 ? round($pChurn / $churnPares, 1) : null];

        // Decisión (contrafactual con tasas típicas; se etiqueta como estimación).
        $margen = ($p['margen_pct'] ?? null) !== null ? $p['margen_pct'] / 100 : 0.30;
        // Contactable = tiene teléfono o es un cliente conocido (la botica sabe quién es).
        $contactable = ! empty($p['telefono']) || ($p['tipo'] ?? '') === 'identificado';
        $nombreContacto = ! empty($p['telefono']) ? 'Recordatorio por WhatsApp' : ($contactable ? 'Llamar o escribir al cliente' : 'Aviso en mostrador (preguntar y registrar celular)');
        $liftContacto = $contactable ? 0.25 : 0.10;   // contacto directo vs. aviso en mostrador
        $liftDescuento = $contactable ? 0.45 : 0.22;
        $tk = $medT > 0 ? $medT : (float) ($p['ticket_promedio'] ?? 0);
        $esc = [
            ['clave' => 'nada', 'nombre' => 'Sin acción', 'p' => $pVolver, 'ticket' => $tk, 'margen_pct' => $margen],
            ['clave' => 'contacto', 'nombre' => $nombreContacto, 'p' => $pVolver + (1 - $pVolver) * $liftContacto, 'ticket' => $tk, 'margen_pct' => $margen],
            ['clave' => 'descuento', 'nombre' => ($contactable ? 'Contacto' : 'Aviso') . ' + 10% de descuento', 'p' => $pVolver + (1 - $pVolver) * $liftDescuento, 'ticket' => $tk * 1.12 * 0.9, 'margen_pct' => max(0.02, $margen - 0.10)],
        ];
        $mejor = null;
        foreach ($esc as &$e) { $e['venta_esperada'] = round($e['p'] * $e['ticket'], 2); $e['margen_esperado'] = round($e['p'] * $e['ticket'] * $e['margen_pct'], 2); $e['p'] = (int) round($e['p'] * 100); $e['ticket'] = round($e['ticket'], 2); $e['margen_pct'] = (int) round($e['margen_pct'] * 100); if ($mejor === null || $e['margen_esperado'] > $mejor['margen_esperado'] + 0.01) $mejor = $e; }
        unset($e);
        // El descuento solo gana si deja claramente más margen (+20% y ≥ S/ 3): si no, la acción barata.
        if ($mejor['clave'] === 'descuento' && ! ($mejor['margen_esperado'] > $esc[1]['margen_esperado'] * 1.2 && $mejor['margen_esperado'] - $esc[1]['margen_esperado'] >= 3)) $mejor = $esc[1];
        if ($mejor['clave'] === 'contacto' && $mejor['margen_esperado'] - $esc[0]['margen_esperado'] < 0.5) $mejor = $esc[0];
        $altoValor = ($pctValor ?? 50) >= 50;
        $responde = $pVolver < 0.65;
        $cuadrante = $altoValor ? ($responde ? 'persuadible' : 'seguro') : ($responde ? 'oportunidad' : 'causa_perdida');
        if ($cuadrante === 'seguro') $mejor = $esc[0];
        if ($cuadrante === 'causa_perdida' && $mejor['clave'] === 'descuento') $mejor = $esc[1];
        $porQue = match ($cuadrante) {
            'persuadible' => 'Vale la pena intervenir: es un perfil de valor y aún no es seguro que vuelva solo.',
            'seguro' => 'No hace falta gastar: tiene ' . round($pVolver * 100) . '% de probabilidad de volver sin incentivo.',
            'oportunidad' => 'Perfil de bajo valor que sí responde: una acción barata (aviso, recordatorio) alcanza.',
            default => 'Bajo valor y poca respuesta esperada: no invertir descuento; solo campañas masivas.',
        };

        // Estado hace 14 días (para narrar el movimiento).
        $dSinAntes = $dSin - 14;
        $estadoAntes = $dSinAntes < 0 ? 'activo' : $this->estadoPara($dSinAntes, $cad, ($p['regularidad_pct'] ?? 50) < 30);

        return [
            'retorno' => ['curva' => $curva, 'p7' => (int) round($p7 * 100), 'p14' => (int) round($p14 * 100), 'p30' => (int) round($p30 * 100), 'ventana' => $ventana, 'esperado_en_dias' => $retornoEsperadoDias, 'abandono_pct' => (int) round($pChurn * 100), 'pausa_normal_pct' => $pausaNormal, 'confianza_temporal_pct' => $confTemporal, 'evidencia' => $evidencia, 'visitas' => $nv, 'dias_historia' => $nv ? (int) Carbon::parse($visitas[0]['fecha'])->diffInDays($hoy, true) : 0],
            'retraso' => ['dias' => $dSin, 'ciclos' => round($dSin / $cad, 1), 'cadencia' => $cad],
            'cambio' => $cambio,
            'atipicas' => $atipicas,
            'consistencia' => $consistencia + ['identidad_pct' => (int) ($p['confianza_pct'] ?? 100), 'posible_mezcla' => $mezcla],
            'estado_antes' => $estadoAntes,
            'canasta' => ['productos' => $canasta, 'ticket_p25' => round($q25, 2), 'ticket_mediana' => round($medT, 2), 'ticket_p75' => round($q75, 2), 'p_reposicion' => (int) round($pReposicion * 100), 'p_volver' => (int) round($pVolver * 100), 'captura_pct' => (int) round($captura * 100)],
            'valor' => ['mensual' => round($vm, 2), 'esperado_90d' => round($esp90, 2), 'en_riesgo_90d' => round($var90, 2), 'esperado_6m' => round($esp6m, 2), 'rango_6m' => [round($esp6m * (1 - $spread), 2), round($esp6m * (1 + $spread), 2)], 'percentil_valor' => $pctValor, 'percentil_frecuencia' => $pctFrecuencia, 'pares' => $paresInfo],
            'decision' => ['escenarios' => $esc, 'mejor' => $mejor['clave'], 'cuadrante' => $cuadrante, 'por_que' => $porQue, 'margen_pct' => (int) round($margen * 100), 'margen_estimado' => ($p['margen_pct'] ?? null) === null, 'contactable' => $contactable,
                'nota' => 'Las tasas de respuesta (+' . round($liftContacto * 100) . '% con recordatorio, +' . round($liftDescuento * 100) . '% con descuento sobre los que no volverían) son valores típicos, no medidos aún en esta tienda.'],
        ];
    }

    /** Estado con las mismas reglas de perfilDesde() para un silencio dado. */
    private function estadoPara(int $dSin, int $cad, bool $irregular): string
    {
        $atraso = $dSin - $cad;
        if ($atraso > max(45, 3 * $cad)) return 'perdido';
        if ($atraso > max(5, (int) round(($irregular ? 1.0 : 0.5) * $cad))) return 'perdiendo';
        if ($atraso >= -7) return 'por_vencer';
        return 'activo';
    }

    /** CDF normal estándar (Abramowitz-Stegun). */
    private function phi(float $z): float
    {
        $t = 1 / (1 + 0.2316419 * abs($z));
        $d = 0.3989423 * exp(-$z * $z / 2);
        $p = 1 - $d * $t * (0.3193815 + $t * (-0.3565638 + $t * (1.781478 + $t * (-1.821256 + $t * 1.330274))));
        return $z >= 0 ? $p : 1 - $p;
    }

    // ── Utilidades ──────────────────────────────────────────────────────────────

    private function contactos(int $cid, array $customerIds): array
    {
        $ids = array_values(array_unique(array_filter(array_map('intval', $customerIds))));
        if (! $ids || ! Schema::hasTable('customers')) return [];
        $hasPhone = Schema::hasColumn('customers', 'phone');
        $out = [];
        foreach (array_chunk($ids, 2000) as $chunk) {
            $hasTipoDoc = Schema::hasColumn('customers', 'document_type');
            $rows = DB::table('customers')->whereIn('id', $chunk)->select('id', 'customer_document', 'customer_name', DB::raw($hasPhone ? 'phone' : 'NULL as phone'), DB::raw($hasTipoDoc ? 'document_type' : 'NULL as document_type'))->get();
            foreach ($rows as $c) $out[(int) $c->id] = ['doc' => $c->customer_document, 'telefono' => $this->telefonoVisible($c->phone), 'tipo_doc' => mb_strtolower((string) ($c->document_type ?? '')), 'nombre' => (string) $c->customer_name];
        }
        return $out;
    }

    private function mediana(array $v): float
    {
        if (! $v) return 0.0;
        sort($v); $n = count($v);
        return $n % 2 ? (float) $v[intdiv($n, 2)] : ($v[$n / 2 - 1] + $v[$n / 2]) / 2;
    }

    private function cv(array $v): float
    {
        $n = count($v);
        if ($n < 2) return 0.0;
        $m = array_sum($v) / $n;
        if ($m <= 0) return 1.0;
        $var = 0.0; foreach ($v as $x) $var += ($x - $m) ** 2;
        return sqrt($var / ($n - 1)) / $m;
    }

    private function jaccard(array $a, array $b): float
    {
        if (! $a || ! $b) return 0.0;
        $i = count(array_intersect($a, $b));
        $u = count(array_unique(array_merge($a, $b)));
        return $u ? $i / $u : 0.0;
    }

    private function nombreCorto(string $n): string
    {
        $n = preg_replace('/\s*\((receta|pharma)\)\s*/i', ' ', $n);
        $n = preg_replace('/\s*-\s*\([^)]*\)\s*$/', '', $n); // laboratorio al final
        $n = trim(preg_replace('/\s+/', ' ', $n));
        return mb_strlen($n) > 48 ? mb_substr($n, 0, 46) . '…' : $n;
    }

    private function maskDoc($doc): ?string
    {
        $d = preg_replace('/\s+/', '', (string) $doc);
        if ($d === '') return null;
        return strlen($d) <= 4 ? str_repeat('*', strlen($d)) : str_repeat('*', strlen($d) - 3) . substr($d, -3);
    }

    private function nombreVisible($nombre): string
    {
        $n = trim((string) $nombre);
        if ($n === '') return '';
        return mb_convert_case(mb_strtolower($n), MB_CASE_TITLE, 'UTF-8');
    }

    private function telefonoVisible($tel): ?string
    {
        $t = preg_replace('/\D+/', '', (string) $tel);
        return $t !== '' ? $t : null;
    }
}
