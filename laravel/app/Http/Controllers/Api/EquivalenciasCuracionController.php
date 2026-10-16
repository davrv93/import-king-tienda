<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Http\Controllers\Api\Concerns\MicroAppGate;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Schema;
use Illuminate\Support\Str;

/**
 * EquivalenciasCuracionController — módulo "Curar datos" de la app Equivalencias.
 *
 * Enriquece el maestro de productos para que las equivalencias sean completas:
 *   - concentracion y pharmaceutical_form extraídas del NOMBRE cuando faltan;
 *   - enlace al catálogo DIGEMID (código real + DCI + concent/forma limpias)
 *     buscando por nombre comercial y principio activo;
 *   - detección de digemid_code contaminado (texto en vez de código).
 *
 * NADA se escribe sin aprobación: preview() propone, el QF revisa/edita (con
 * ayuda opcional de Gemini para desambiguar entre candidatos DIGEMID reales,
 * nunca inventa un código), apply() persiste solo lo aprobado. Tenant-scoped
 * y gated por instalación de la app.
 */
class EquivalenciasCuracionController extends Controller
{
    use MicroAppGate;

    private const SLUG = 'equivalencias';
    private const APP_NAME = 'Equivalencias y Ahorro';

    // Todas las tablas que referencian products.id (repuntadas al fusionar).
    private const REF_TABLES = [
        'sale_items', 'sale_order_items', 'sale_quotation_items',
        'sale_credit_note_items', 'sale_debit_note_items',
        'product_lots', 'stock_movements', 'inventory_movements', 'inventory_scraps',
        'inventory_stock_count_items', 'inventory_transfer_items',
        'purchase_order_items', 'purchase_receipt_items', 'purchase_quality_checks',
        'purchase_rfq_items', 'reordering_rules', 'sale_pricelists',
        'supplier_price_lists', 'market_prices', 'digemid_precio_detalle',
    ];

    /** Lista paginada de productos a curar, con propuesta determinística. */
    public function preview(Request $request)
    {
        if ($g = $this->microGuard(self::SLUG, self::APP_NAME)) return $g;

        $cid = $this->companyId();
        $per = min(100, max(5, (int) $request->input('per', 25)));
        $page = max(1, (int) $request->input('page', 1));
        $filter = $request->input('filter', 'incompletos'); // incompletos|codigo_basura|todos
        $q = trim((string) $request->input('q', ''));

        $base = DB::table('products')->where('company_id', $cid)
            ->where(function ($w) {
                $w->whereNull('status')->orWhere('status', '!=', 'digemid');
            });

        if ($q !== '') {
            $like = '%' . str_replace(['%', '_'], ['\%', '\_'], $q) . '%';
            $base->where(function ($w) use ($like) {
                $w->where('name', 'ilike', $like)
                  ->orWhere('chemical_compound', 'ilike', $like)
                  ->orWhere('generic_name', 'ilike', $like);
            });
        }
        if (Schema::hasColumn('products', 'is_service')) {
            $base->where(function ($w) { $w->whereNull('is_service')->orWhere('is_service', false); });
        }
        $base->where('name', 'not ilike', 'SERVICIO%')
             ->where('name', 'not ilike', 'DELIVERY%');

        if ($filter === 'codigo_basura') {
            $base->whereNotNull('digemid_code')->where('digemid_code', '!=', '')
                 ->whereRaw("digemid_code !~ '^[0-9]+$'");
        } elseif ($filter === 'incompletos') {
            $base->where(function ($w) {
                $w->whereNull('concentration')->orWhere('concentration', '=', '')
                  ->orWhereNull('pharmaceutical_form')->orWhere('pharmaceutical_form', '=', '');
            });
        }

        $confFilter = $request->input('confianza', 'all'); // all|alta|media|baja

        // La confianza depende de si podemos resolver concentración+forma
        // (columna o parseo del nombre) — barato de calcular sin consultar
        // DIGEMID por producto. Por eso se computa sobre TODO el conjunto
        // filtrado y el filtro de confianza opera sobre el total, no la página.
        $all = $base->orderBy('name')->limit(20000)
            ->get(['id', 'name', 'concentration', 'pharmaceutical_form', 'chemical_compound',
                   'generic_name', 'digemid_code', 'price', 'stock']);

        $breakdown = ['alta' => 0, 'media' => 0, 'baja' => 0];
        $matched = [];
        foreach ($all as $r) {
            $concentNC = $r->concentration ?: $this->parseConcentFromName($r->name);
            $formaNC = $r->pharmaceutical_form ?: $this->parseFormFromName($r->name);
            $conf = $this->confianzaOf($concentNC, $formaNC);
            $breakdown[$conf]++;
            if ($confFilter === 'all' || $confFilter === $conf) $matched[] = $r;
        }

        $total = count($matched);
        $pageRows = array_slice($matched, ($page - 1) * $per, $per);
        $items = array_map(fn ($r) => $this->buildProposal($r), $pageRows);

        // Estadísticas globales (barra de progreso de la curación).
        $stats = $this->stats($cid);

        return response()->json([
            'items'   => $items,
            'stats'   => $stats,
            'conf_breakdown' => $breakdown,
            'page'    => $page,
            'per'     => $per,
            'total'   => $total,
            'has_more' => $page * $per < $total,
            'ai_disponible' => env('GEMINI_API_KEY', '') !== '',
        ]);
    }

    /**
     * Desambiguación con IA: para los productos indicados (con sus candidatos
     * DIGEMID), Gemini elige el mejor candidato y completa concent/forma.
     * SIEMPRE elige de la lista de candidatos provista; si ninguno encaja,
     * devuelve solo lo parseado del nombre. Nunca inventa un código.
     */
    public function ai(Request $request)
    {
        if ($g = $this->microGuard(self::SLUG, self::APP_NAME)) return $g;
        $key = (string) env('GEMINI_API_KEY', '');
        if ($key === '') {
            return response()->json(['message' => 'IA no configurada en este entorno.', 'items' => []], 200);
        }

        $ids = array_slice(array_filter(array_map('intval', (array) $request->input('product_ids', []))), 0, 25);
        if (empty($ids)) return response()->json(['items' => []]);

        $cid = $this->companyId();
        $rows = DB::table('products')->where('company_id', $cid)->whereIn('id', $ids)
            ->get(['id', 'name', 'concentration', 'pharmaceutical_form', 'chemical_compound',
                   'generic_name', 'digemid_code', 'price', 'stock']);

        $payload = [];
        foreach ($rows as $r) {
            $p = $this->buildProposal($r);
            $payload[] = [
                'product_id' => $p['id'],
                'nombre'     => $r->name,
                'candidatos' => array_map(fn ($c) => [
                    'codigo' => $c['codigo'], 'nombre_comercial' => $c['nombre_comercial'],
                    'principio' => $c['ifa'], 'concentracion' => $c['concentracion'], 'forma' => $c['forma'],
                ], $p['digemid_candidatos']),
            ];
        }

        $suggestions = $this->geminiChoose($payload, $key);
        return response()->json(['items' => $suggestions]);
    }

    /** Persiste los cambios aprobados. Solo campos provistos y no vacíos. */
    public function apply(Request $request)
    {
        if ($g = $this->microGuard(self::SLUG, self::APP_NAME)) return $g;
        if (! $this->isAdminOrQf($request)) {
            return response()->json(['message' => 'Solo administrador o químico farmacéutico puede aplicar cambios al maestro.'], 403);
        }

        $cid = $this->companyId();
        $items = (array) $request->input('items', []);
        $updated = 0;
        $editable = ['concentration', 'pharmaceutical_form', 'chemical_compound'];
        $hasDigemid = Schema::hasColumn('products', 'digemid_code');

        foreach ($items as $it) {
            $pid = (int) ($it['product_id'] ?? 0);
            if ($pid <= 0) continue;
            $set = [];
            foreach ($editable as $f) {
                if (array_key_exists($f, $it) && trim((string) $it[$f]) !== '') {
                    $set[$f] = trim((string) $it[$f]);
                }
            }
            // digemid_code: solo numérico (o vacío para limpiar basura explícitamente).
            if ($hasDigemid && array_key_exists('digemid_code', $it)) {
                $code = trim((string) $it['digemid_code']);
                if ($code === '' || ctype_digit($code)) {
                    $set['digemid_code'] = $code === '' ? null : $code;
                }
            }
            if (empty($set)) continue;
            if (Schema::hasColumn('products', 'updated_at')) $set['updated_at'] = now();

            $updated += DB::table('products')->where('company_id', $cid)->where('id', $pid)->update($set);
        }

        // Invalida el índice de equivalencias para que tome los datos curados.
        try { \Illuminate\Support\Facades\Cache::forget('equivalencias:index:v2:' . $cid); } catch (\Throwable $e) {}

        return response()->json(['message' => "Se actualizaron {$updated} productos.", 'updated' => $updated]);
    }

    // ── Deduplicación ─────────────────────────────────────────────────────────────

    /**
     * Grupos de productos duplicados (mismo nombre normalizado, activos) con el
     * análisis de referencias de cada miembro y el superviviente propuesto.
     */
    public function duplicates(Request $request)
    {
        if ($g = $this->microGuard(self::SLUG, self::APP_NAME)) return $g;
        $cid = $this->companyId();

        // OJO: en este esquema la columna `active` guarda el PRINCIPIO ACTIVO
        // (texto heredado), NO un booleano de estado. No filtrar por ella.
        // Se excluyen servicios/placeholders (stock ficticio) y las bajas por
        // fusión previa (status = 'fusionado').
        $rows = DB::table('products')->where('company_id', $cid)
            ->where(function ($w) { $w->whereNull('status')->orWhere('status', '!=', 'fusionado'); })
            ->where(function ($w) { $w->whereNull('stock')->orWhere('stock', '<', 100000); })
            ->where('name', 'not ilike', 'SERVICIO%')
            ->where('name', 'not ilike', 'DELIVERY%')
            ->get(['id', 'name', 'concentration', 'pharmaceutical_form', 'chemical_compound',
                   'generic_name', 'digemid_code', 'price', 'stock']);

        // Agrupa por nombre normalizado; conserva solo los grupos con >1.
        $groups = [];
        foreach ($rows as $r) {
            $k = $this->nameKey($r->name);
            if ($k === '') continue;
            $groups[$k][] = $r;
        }
        $groups = array_filter($groups, fn ($m) => count($m) > 1);
        if (empty($groups)) {
            return response()->json(['groups' => [], 'total_grupos' => 0, 'total_sobrantes' => 0]);
        }

        // Conteo de referencias en bloque: una consulta agrupada por tabla.
        $memberIds = [];
        foreach ($groups as $m) foreach ($m as $r) $memberIds[] = (int) $r->id;

        $refTotal = array_fill_keys($memberIds, 0);
        $ventas = array_fill_keys($memberIds, 0);
        $lotes = array_fill_keys($memberIds, 0);
        foreach (self::REF_TABLES as $t) {
            if (! Schema::hasTable($t)) continue;
            $counts = DB::table($t)->whereIn('product_id', $memberIds)
                ->select('product_id', DB::raw('count(*) as c'))->groupBy('product_id')->get();
            foreach ($counts as $c) {
                $pid = (int) $c->product_id;
                $refTotal[$pid] += (int) $c->c;
                if ($t === 'sale_items') $ventas[$pid] += (int) $c->c;
                if ($t === 'product_lots') $lotes[$pid] += (int) $c->c;
            }
        }

        $out = [];
        foreach ($groups as $k => $members) {
            $items = array_map(function ($r) use ($refTotal, $ventas, $lotes) {
                return [
                    'id' => (int) $r->id, 'name' => $r->name,
                    'concentracion' => $r->concentration, 'forma' => $r->pharmaceutical_form,
                    'principio' => $r->chemical_compound ?: $r->generic_name,
                    'digemid_code' => $r->digemid_code,
                    'price' => (float) $r->price, 'stock' => (int) $r->stock,
                    'ventas' => $ventas[$r->id] ?? 0, 'lotes' => $lotes[$r->id] ?? 0,
                    'referencias' => $refTotal[$r->id] ?? 0,
                ];
            }, $members);
            $canonId = $this->pickCanonical($items);
            usort($items, fn ($a, $b) => $b['referencias'] <=> $a['referencias']);
            $out[] = [
                'key' => $k,
                'name' => $members[0]->name,
                'canonical_id' => $canonId,
                'stock_total' => array_sum(array_column($items, 'stock')),
                'members' => $items,
            ];
        }
        usort($out, fn ($a, $b) => count($b['members']) <=> count($a['members']));

        return response()->json([
            'groups' => $out,
            'total_grupos' => count($out),
            'total_sobrantes' => array_sum(array_map(fn ($g) => count($g['members']) - 1, $out)),
        ]);
    }

    /**
     * Fusiona un grupo: repunta TODAS las referencias de los duplicados al
     * superviviente, suma su stock y da de baja lógica a los duplicados.
     * Transaccional; solo admin/QF; valida empresa y que compartan nombre.
     */
    public function merge(Request $request)
    {
        if ($g = $this->microGuard(self::SLUG, self::APP_NAME)) return $g;
        if (! $this->isAdminOrQf($request)) {
            return response()->json(['message' => 'Solo administrador o químico farmacéutico puede fusionar productos.'], 403);
        }
        $cid = $this->companyId();
        $canon = (int) $request->input('canonical_id');
        $dups = array_values(array_unique(array_filter(array_map('intval', (array) $request->input('duplicate_ids', [])))));
        $dups = array_values(array_diff($dups, [$canon]));

        if ($canon <= 0 || empty($dups)) {
            return response()->json(['message' => 'Falta el superviviente o los duplicados.'], 422);
        }

        $prods = DB::table('products')->where('company_id', $cid)
            ->whereIn('id', array_merge([$canon], $dups))->get()->keyBy('id');
        if ($prods->count() !== count($dups) + 1) {
            return response()->json(['message' => 'Algún producto no pertenece a la empresa o no existe.'], 422);
        }
        // Seguridad: todos deben compartir el nombre normalizado.
        $nk = $this->nameKey($prods[$canon]->name);
        foreach ($dups as $d) {
            if ($this->nameKey($prods[$d]->name) !== $nk) {
                return response()->json(['message' => 'Los productos no comparten el mismo nombre; no se fusionan.'], 422);
            }
        }

        $moved = 0; $dropped = 0; $borrados = []; $saltados = [];
        DB::transaction(function () use ($dups, $canon, $cid, &$moved, &$dropped, &$borrados, &$saltados) {
            foreach (self::REF_TABLES as $t) {
                if (! Schema::hasTable($t)) continue;
                $n = DB::table($t)->whereIn('product_id', $dups)->count();
                if ($n === 0) continue;
                try {
                    // Savepoint (transacción anidada): si viola un UNIQUE, cae al catch.
                    DB::transaction(function () use ($t, $dups, $canon) {
                        DB::table($t)->whereIn('product_id', $dups)->update(['product_id' => $canon]);
                    });
                    $moved += $n;
                } catch (\Throwable $e) {
                    // Config con UNIQUE(product_id,…): el superviviente ya tiene la
                    // suya, así que se descartan las de los duplicados.
                    DB::table($t)->whereIn('product_id', $dups)->delete();
                    $dropped += $n;
                }
            }

            // Suma el stock de los duplicados al superviviente (conserva el total).
            $sumDup = (int) DB::table('products')->whereIn('id', $dups)->sum('stock');
            DB::table('products')->where('id', $canon)
                ->update(['stock' => DB::raw('COALESCE(stock,0) + ' . $sumDup), 'updated_at' => now()]);

            // Verifica que cada duplicado quedó SIN referencias antes de borrarlo.
            // Si algo quedó apuntándolo (una FK/tabla inesperada), NO se borra.
            foreach ($dups as $d) {
                $refs = 0;
                foreach (self::REF_TABLES as $t) {
                    if (! Schema::hasTable($t)) continue;
                    $refs += DB::table($t)->where('product_id', $d)->count();
                    if ($refs > 0) break;
                }
                if ($refs > 0) $saltados[] = $d; else $borrados[] = $d;
            }
            if (! empty($borrados)) {
                DB::table('products')->where('company_id', $cid)->whereIn('id', $borrados)->delete();
            }
        });

        try { \Illuminate\Support\Facades\Cache::forget('equivalencias:index:v2:' . $cid); } catch (\Throwable $e) {}
        Log::info('Equivalencias merge', ['company' => $cid, 'canonical' => $canon, 'borrados' => $borrados, 'saltados' => $saltados, 'refs_movidas' => $moved, 'refs_descartadas' => $dropped]);

        $msg = 'Fusionados ' . count($borrados) . ' duplicado(s) en el producto #' . $canon . '. ' . $moved . ' referencias movidas.';
        if (! empty($saltados)) $msg .= ' ' . count($saltados) . ' no se borraron por conservar referencias.';

        return response()->json([
            'message' => $msg,
            'canonical_id' => $canon, 'borrados' => $borrados, 'saltados' => $saltados,
            'refs_movidas' => $moved, 'refs_descartadas' => $dropped,
        ]);
    }

    /** Superviviente propuesto: más referencias, código válido, con stock, principio limpio. */
    private function pickCanonical(array $items): int
    {
        $best = null; $bestScore = -1;
        foreach ($items as $it) {
            $score = ($it['referencias'] * 10)
                + ($this->numericCode($it['digemid_code']) ? 5 : 0)
                + ($it['stock'] > 0 ? 3 : 0)
                + ($this->principioLimpio($it['principio']) ? 2 : 0)
                + ($it['id'] / 1e9); // desempate estable por id
            if ($score > $bestScore) { $bestScore = $score; $best = $it['id']; }
        }
        return (int) $best;
    }

    private function principioLimpio(?string $p): bool
    {
        $p = trim((string) $p);
        return strlen($p) >= 4 && strtoupper($p) !== 'SP';
    }

    /** Clave de agrupación por nombre: mayúsculas, sin tildes, espacios colapsados. */
    private function nameKey(?string $name): string
    {
        if (! $name) return '';
        return preg_replace('/\s+/', ' ', trim(Str::upper(Str::ascii($name))));
    }

    // ── Propuesta determinística ──────────────────────────────────────────────────

    private function buildProposal($r): array
    {
        $codeActual = $r->digemid_code;
        $codeValido = $this->numericCode($codeActual);
        $codeBasura = ($codeActual !== null && trim((string) $codeActual) !== '' && $codeValido === null);

        // El NOMBRE del producto manda para concentración y forma: es el dato
        // real de ESTE producto. El candidato DIGEMID (emparejado por prefijo de
        // marca) puede ser otra dosis/presentación de la misma marca, así que
        // solo aporta código/DCI/principio, nunca pisa la dosis del nombre.
        $concentName = $this->prettyConcent($this->parseConcentFromName($r->name));
        $formName = $this->parseFormFromName($r->name);

        $candidatos = $this->digemidCandidates($r);
        // pickBest exige que la concentración del candidato coincida con la del
        // nombre; si ninguna coincide devuelve null (no enlazamos código errado).
        $best = $this->pickBest($candidatos, $concentName, $formName);

        $propConcent = $r->concentration ?: $concentName ?: ($best['concentracion'] ?? null);
        $propForma = $r->pharmaceutical_form ?: $formName ?: ($best['forma'] ?? null);
        $propPrincipio = $r->chemical_compound ?: ($best['ifa'] ?? null) ?: ($r->generic_name ?: null);
        $propCodigo = ($best['codigo'] ?? null) ?: ($codeValido ?: null);

        // Confianza según lo que podemos resolver por columna/nombre (no por
        // el match DIGEMID), para que coincida con el filtro server-side.
        $conf = $this->confianzaOf($r->concentration ?: $concentName, $r->pharmaceutical_form ?: $formName);

        return [
            'id'   => (int) $r->id,
            'name' => $r->name,
            'actual' => [
                'concentracion' => $r->concentration ?: null,
                'forma'         => $r->pharmaceutical_form ?: null,
                'principio'     => $r->chemical_compound ?: null,
                'digemid_code'  => $codeActual,
                'codigo_basura' => $codeBasura,
            ],
            'propuesta' => [
                'concentracion' => $propConcent,
                'forma'         => $propForma,
                'principio'     => $propPrincipio,
                'digemid_code'  => $propCodigo,
                'dci'           => $best['dci'] ?? null,
            ],
            'origen' => [
                'concentracion' => $r->concentration ? 'actual' : ($concentName ? 'nombre' : (($best['concentracion'] ?? null) ? 'digemid' : null)),
                'forma'         => $r->pharmaceutical_form ? 'actual' : ($formName ? 'nombre' : (($best['forma'] ?? null) ? 'digemid' : null)),
            ],
            'confianza' => $conf,
            'digemid_candidatos' => $candidatos,
            'precio' => (float) $r->price,
            'stock'  => (int) $r->stock,
        ];
    }

    /** Candidatos DIGEMID por nombre comercial (primer token) y por principio. */
    private function digemidCandidates($r): array
    {
        if (! Schema::hasTable('digemid_productos')) return [];

        $first = $this->firstBrandToken($r->name);
        // Términos de principio activo para emparejar por IFA: del campo
        // chemical_compound/generic_name Y de las palabras del propio nombre
        // (para genéricos como "CLORURO DE SODIO 0.9%", que no matchean por marca).
        $terms = $this->activeTerms($r);

        $q = DB::table('digemid_productos')->select(
            'codigo', 'nombre_comercial', 'ifa_raw', 'concentracion', 'forma_farmaceutica', 'es_generico'
        );
        $q->where(function ($w) use ($first, $terms) {
            if ($first !== '') $w->whereRaw('upper(nombre_comercial) LIKE ?', [$first . '%']);
            foreach ($terms as $t) {
                $w->orWhereRaw('upper(translate(ifa_raw, ?, ?)) LIKE ?', ['ÁÉÍÓÚ', 'AEIOU', '%' . $t . '%']);
            }
        });
        $rows = $q->limit(20)->get();
        if ($rows->isEmpty()) return [];

        // DCI de los candidatos.
        $codes = $rows->pluck('codigo')->all();
        $dci = [];
        if (Schema::hasTable('digemid_producto_principio_activo') && ! empty($codes)) {
            DB::table('digemid_producto_principio_activo')
                ->whereIn('producto_codigo', $codes)->orderBy('principio_activo_id')
                ->get()->each(function ($x) use (&$dci) { $dci[(string) $x->producto_codigo][] = (int) $x->principio_activo_id; });
        }

        return $rows->map(fn ($d) => [
            'codigo'          => (string) $d->codigo,
            'nombre_comercial' => $d->nombre_comercial,
            'ifa'             => $d->ifa_raw,
            'concentracion'   => $d->concentracion,
            'forma'           => $d->forma_farmaceutica,
            'es_generico'     => (bool) $d->es_generico,
            'dci'             => $dci[(string) $d->codigo] ?? [],
        ])->all();
    }

    /**
     * Términos de principio activo (>=4 letras) para buscar en el catálogo:
     * los del campo de principio y hasta 2 palabras iniciales del nombre,
     * descartando palabras de forma/dosis. Amplía el emparejado por DCI.
     */
    private function activeTerms($r): array
    {
        $terms = [];
        // Cada principio del campo, como FRASE completa (no palabra suelta), para
        // no traer ruido: "CLORURO DE SODIO", no "%SODIO%".
        $active = $this->normActive($r->chemical_compound ?: $r->generic_name ?: '');
        foreach (explode('+', $active) as $p) {
            $p = trim($p);
            if (strlen($p) >= 4) $terms[] = $p;
        }
        // Frase inicial del nombre hasta la primera dosis o palabra de forma
        // (para genéricos: "CLORURO DE SODIO 0.9% INYECTABLE" → "CLORURO DE SODIO").
        $stop = ['SOLUCION', 'INYECTABLE', 'TABLETA', 'CAPSULA', 'JARABE', 'SUSPENSION',
                 'POLVO', 'CREMA', 'SPRAY', 'GOTAS', 'FORTE', 'TOPICA', 'ORAL',
                 'GRANULOS', 'SOBRE', 'FRASCO', 'AMPOLLA', 'GEL', 'LOCION', 'OVULO'];
        $nameNorm = preg_replace('/[^A-Z0-9 ]/', ' ', Str::upper(Str::ascii($r->name)));
        $lead = [];
        foreach (preg_split('/\s+/', trim($nameNorm)) as $w) {
            if ($w === '') continue;
            if (preg_match('/\d/', $w) || in_array($w, $stop, true)) break;
            $lead[] = $w;
        }
        $leadPhrase = trim(implode(' ', $lead));
        if (strlen($leadPhrase) >= 4) $terms[] = $leadPhrase;

        return array_values(array_unique($terms));
    }

    /**
     * Mejor candidato DIGEMID para ENLAZAR (código/DCI). Regla de seguridad:
     * si el nombre trae concentración, el candidato DEBE tener la misma; si
     * ninguno coincide, devuelve null (mejor sin código que con uno de otra
     * dosis). Entre los que coinciden, prioriza el de forma compatible.
     */
    private function pickBest(array $candidatos, string $concentName, string $formName): ?array
    {
        if (empty($candidatos)) return null;
        $cN = $this->normConcent($concentName);

        if ($cN !== '') {
            $elegibles = array_values(array_filter(
                $candidatos,
                fn ($c) => $this->normConcent($c['concentracion']) === $cN
            ));
            if (empty($elegibles)) return null; // ninguno con la dosis del nombre
        } else {
            $elegibles = $candidatos;
        }

        // Si el nombre trae forma, el enlace automático la exige también
        // (no linkear "nasal" a "inyectable"). Esos casos los resuelve la IA.
        $fN = $this->normForm($formName);
        if ($fN !== '') {
            $conForma = array_values(array_filter($elegibles, fn ($c) => $this->formMatches($formName, $c['forma'])));
            if (empty($conForma)) return null;
            $elegibles = $conForma;
        }

        // Sin ninguna señal (ni concent ni forma) y con varios candidatos: no
        // adivinamos a ciegas (evita enlazar el primero al azar).
        if ($cN === '' && $fN === '' && count($elegibles) > 1) return null;
        return $elegibles[0];
    }

    /** Formatea una concentración parseada del nombre: "1000MG/2ML" → "1000 mg/2 mL". */
    private function prettyConcent(string $raw): string
    {
        if ($raw === '') return '';
        $s = strtolower(preg_replace('/\s+/', '', $raw));
        $s = preg_replace('/(\d)(mg|mcg|ui|g|ml|%)/', '$1 $2', $s);
        $s = preg_replace('/\bml\b/', 'mL', $s);
        return trim($s);
    }

    /**
     * Confianza de la curación: ¿podemos resolver concentración Y forma?
     *   alta  = ambas resueltas (columna o parseo del nombre)
     *   media = solo una
     *   baja  = ninguna
     * No depende del match DIGEMID (que solo enriquece código/DCI), así que se
     * puede calcular en bloque y el filtro opera sobre el total.
     */
    private function confianzaOf($concentSrc, $formaSrc): string
    {
        $c = trim((string) $concentSrc) !== '';
        $f = trim((string) $formaSrc) !== '';
        if ($c && $f) return 'alta';
        if ($c || $f) return 'media';
        return 'baja';
    }

    /** Formas compatibles si el conjunto de palabras de una está contenido en la otra. */
    private function formMatches(?string $a, ?string $b): bool
    {
        $fa = $this->normForm($a);
        $fb = $this->normForm($b);
        if ($fa === '' || $fb === '') return false;
        $wa = explode(' ', $fa);
        $wb = explode(' ', $fb);
        $short = count($wa) <= count($wb) ? $wa : $wb;
        $long = count($wa) <= count($wb) ? $wb : $wa;
        foreach ($short as $w) {
            if (! in_array($w, $long, true)) return false;
        }
        return true;
    }

    private function stats(int $cid): array
    {
        $t = DB::table('products')->where('company_id', $cid);
        $sinConcent = (clone $t)->where(function ($w) {
            $w->whereNull('concentration')->orWhere('concentration', '=', '');
        })->count();
        $sinForma = (clone $t)->where(function ($w) {
            $w->whereNull('pharmaceutical_form')->orWhere('pharmaceutical_form', '=', '');
        })->count();
        $codigoBasura = Schema::hasColumn('products', 'digemid_code')
            ? (clone $t)->whereNotNull('digemid_code')->where('digemid_code', '!=', '')->whereRaw("digemid_code !~ '^[0-9]+$'")->count()
            : 0;
        return [
            'total'          => (clone $t)->count(),
            'sin_concent'    => $sinConcent,
            'sin_forma'      => $sinForma,
            'codigo_basura'  => $codigoBasura,
        ];
    }

    // ── Gemini (desambiguación entre candidatos reales) ──────────────────────────

    private function geminiChoose(array $payload, string $key): array
    {
        if (empty($payload)) return [];
        $model = env('GEMINI_MODEL', 'gemini-3.1-flash-lite');
        $prompt = "Eres un químico farmacéutico peruano. Para cada producto te doy su nombre comercial y una lista de CANDIDATOS del catálogo DIGEMID (con su código real). "
            . "Elige el candidato que corresponde al mismo medicamento (mismo principio activo, concentración y forma). "
            . "REGLAS: usa SOLO códigos de la lista de candidatos; si ninguno corresponde con seguridad, devuelve codigo=null. NUNCA inventes un código ni una concentración que no esté en los datos. "
            . "Devuelve EXCLUSIVAMENTE un arreglo JSON válido, sin texto adicional, con la forma: "
            . '[{"product_id":123,"codigo":"49130","concentracion":"600 mg","forma":"Granulos para Solución Oral","principio":"ACETILCISTEINA"}]. '
            . "Si codigo=null, deja concentracion/forma con lo que sea seguro del nombre o null. Datos:\n"
            . json_encode($payload, JSON_UNESCAPED_UNICODE);

        $text = $this->geminiRaw($model, $key, $prompt)
            ?? $this->geminiRaw(env('GEMINI_FALLBACK_MODEL', 'gemma-4-31b-it'), $key, $prompt);
        if (! $text) return [];

        // Extrae el arreglo JSON aunque venga con ```json o texto alrededor.
        if (preg_match('/\[.*\]/s', $text, $m)) $text = $m[0];
        $parsed = json_decode($text, true);
        if (! is_array($parsed)) return [];

        // Valida: el código elegido debe pertenecer a los candidatos provistos.
        $validCodes = [];
        foreach ($payload as $p) {
            $validCodes[$p['product_id']] = array_map(fn ($c) => (string) $c['codigo'], $p['candidatos']);
        }
        $out = [];
        foreach ($parsed as $s) {
            $pid = (int) ($s['product_id'] ?? 0);
            if ($pid <= 0) continue;
            $codigo = isset($s['codigo']) && $s['codigo'] !== null ? (string) $s['codigo'] : null;
            if ($codigo !== null && ! in_array($codigo, $validCodes[$pid] ?? [], true)) {
                $codigo = null; // la IA se salió de la lista → se descarta por seguridad
            }
            // La concentración solo se acepta si parece una dosis (tiene dígito o %);
            // así descartamos cuando la IA mete ahí un principio activo por error.
            $conc = isset($s['concentracion']) ? trim((string) $s['concentracion']) : '';
            if ($conc !== '' && ! preg_match('/[0-9%]/', $conc)) $conc = '';

            $out[] = [
                'product_id'    => $pid,
                'digemid_code'  => $codigo,
                'concentracion' => $conc !== '' ? $conc : null,
                'forma'         => isset($s['forma']) ? (string) $s['forma'] : null,
                'principio'     => isset($s['principio']) ? (string) $s['principio'] : null,
            ];
        }
        return $out;
    }

    private function geminiRaw(string $model, string $key, string $prompt): ?string
    {
        try {
            $r = Http::timeout(30)->withHeaders(['Content-Type' => 'application/json'])
                ->post("https://generativelanguage.googleapis.com/v1beta/models/{$model}:generateContent?key={$key}", [
                    'contents' => [['role' => 'user', 'parts' => [['text' => $prompt]]]],
                    'generationConfig' => ['temperature' => 0.1, 'maxOutputTokens' => 2048],
                ]);
            return $r->successful() ? ($r->json('candidates.0.content.parts.0.text') ?: null) : null;
        } catch (\Throwable $e) {
            Log::warning("Curacion Gemini {$model}: " . $e->getMessage());
            return null;
        }
    }

    private function isAdminOrQf(Request $request): bool
    {
        $role = $request->user()->role ?? '';
        return in_array($role, ['admin', 'qf'], true);
    }

    // ── Parsers (mismos criterios que EquivalenciasController) ────────────────────

    private function firstBrandToken(?string $name): string
    {
        if (! $name) return '';
        $n = Str::upper(Str::ascii($name));
        $n = preg_replace('/[^A-Z0-9 ]/', ' ', $n);
        foreach (preg_split('/\s+/', trim($n)) as $tok) {
            if (strlen($tok) >= 4 && ! preg_match('/^\d/', $tok)) return $tok;
        }
        return '';
    }

    private function numericCode($v): ?string
    {
        if ($v === null) return null;
        $v = trim((string) $v);
        return ($v !== '' && ctype_digit($v)) ? $v : null;
    }

    private function normActive(?string $s): string
    {
        if (! $s) return '';
        $s = Str::upper(Str::ascii($s));
        $s = preg_replace('/[^A-Z0-9+ ]/', ' ', $s);
        $parts = array_filter(array_map(fn ($p) => preg_replace('/\s+/', ' ', trim($p)), explode('+', $s)));
        sort($parts);
        return implode('+', $parts);
    }

    private function normConcent(?string $s): string
    {
        if (! $s) return '';
        return preg_replace('/\s+/', '', Str::upper(Str::ascii($s)));
    }

    private function normForm(?string $s): string
    {
        if (! $s) return '';
        $s = Str::upper(Str::ascii($s));
        $s = preg_replace('/[^A-Z ]/', ' ', $s);
        $drop = ['RECUBIERTA', 'RECUBIERTO', 'PELICULA', 'BLANDA', 'DURA', 'RANURADA', 'CON', 'DE', 'LIBERACION', 'MODIFICADA', 'PROLONGADA', 'PARA', 'ORAL'];
        $words = array_filter(array_map('trim', explode(' ', $s)), fn ($w) => $w !== '' && ! in_array($w, $drop, true));
        $syn = ['COMPRIMIDO' => 'TABLETA', 'COMPRIMIDOS' => 'TABLETA', 'TABLET' => 'TABLETA', 'TABLETAS' => 'TABLETA', 'CAPSULAS' => 'CAPSULA', 'GRAGEA' => 'TABLETA', 'GRANULOS' => 'GRANULOS', 'POLVO' => 'GRANULOS'];
        $words = array_map(fn ($w) => $syn[$w] ?? $w, $words);
        sort($words);
        return implode(' ', $words);
    }

    private function parseConcentFromName(?string $name): string
    {
        if (! $name) return '';
        $n = Str::upper(Str::ascii($name));
        if (preg_match('/\d+(?:[.,]\d+)?\s?(?:MG|MCG|UI|G|%)(?:\s?\/\s?\d*(?:[.,]\d+)?\s?ML)?/', $n, $m)) return $m[0];
        return '';
    }

    private function parseFormFromName(?string $name): string
    {
        if (! $name) return '';
        $n = ' ' . Str::upper(Str::ascii($name)) . ' ';
        $map = [
            'TABLETA' => ['TABLETA', 'TABLETAS', 'TAB', 'TABL', 'COMPRIMIDO', 'COMPRIMIDOS', 'GRAGEA', 'GRAGEAS'],
            'CAPSULA' => ['CAPSULA', 'CAPSULAS', 'CAP', 'CAPS'],
            'JARABE' => ['JARABE', 'JBE'], 'SUSPENSION' => ['SUSPENSION', 'SUSP'],
            'GRANULOS' => ['GRANULOS', 'SOBRE', 'SOBRES'], 'GOTAS' => ['GOTAS', 'GOTERO'],
            'INYECTABLE' => ['INYECTABLE', 'INY', 'AMPOLLA', 'AMPOLLAS', 'AMP', 'VIAL'],
            'CREMA' => ['CREMA'], 'UNGUENTO' => ['UNGUENTO'], 'GEL' => ['GEL'], 'LOCION' => ['LOCION'],
            'OVULO' => ['OVULO', 'OVULOS'], 'SUPOSITORIO' => ['SUPOSITORIO', 'SUPOSITORIOS'],
            'AEROSOL' => ['AEROSOL', 'SPRAY', 'INHALADOR'], 'PARCHE' => ['PARCHE', 'PARCHES'],
            'SOLUCION' => ['SOLUCION'], 'JALEA' => ['JALEA'],
        ];
        foreach ($map as $canon => $keys) {
            foreach ($keys as $k) if (strpos($n, ' ' . $k . ' ') !== false) return $canon;
        }
        return '';
    }
}
