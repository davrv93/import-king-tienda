<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Http\Controllers\Api\Concerns\MicroAppGate;
use App\Support\ProductoVigente;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;
use Illuminate\Support\Str;

/**
 * EquivalenciasController — microapp "Equivalencias y Ahorro" (slug: equivalencias).
 *
 * Sugiere, sobre el INVENTARIO REAL de la empresa (no el catálogo global),
 * productos equivalentes cuando:
 *   1. el producto pedido NO tiene stock  → sustituto disponible;
 *   2. el producto pedido SÍ tiene stock   → alternativa equivalente más barata.
 *
 * Criterio de equivalencia (estricto, según definición del negocio): mismo
 * principio activo + misma concentración + misma forma farmacéutica. El
 * principio activo se determina de forma autoritativa cruzando
 * products.digemid_code con el catálogo DIGEMID (digemid_productos /
 * digemid_producto_principio_activo). Si un producto no tiene digemid_code —o
 * si el catálogo DIGEMID aún no está cargado en este entorno— cae al campo
 * local chemical_compound / generic_name. Nunca inventa equivalencias: si no
 * puede determinar el principio activo, ese producto no participa.
 *
 * Determinístico, gated por instalación y tenant-scoped.
 */
class EquivalenciasController extends Controller
{
    use MicroAppGate;

    private const SLUG = 'equivalencias';
    private const APP_NAME = 'Equivalencias y Ahorro';
    private const INDEX_TTL = 300; // 5 min de caché del índice de firmas por empresa
    private const INDEX_VER = 'v2'; // súbelo para invalidar el índice cacheado tras cambios de lógica

    /** Sugerencias para un producto concreto (lo consume el POS y la vista). */
    public function suggest(Request $request)
    {
        if ($g = $this->microGuard(self::SLUG, self::APP_NAME)) return $g;

        $productId = (int) $request->input('product_id');
        if ($productId <= 0) {
            return response()->json(['message' => 'Falta product_id.'], 422);
        }
        $limit = min(20, max(1, (int) $request->input('limit', 8)));

        $index = $this->buildIndex();
        $base = $index['by_id'][$productId] ?? null;
        if (! $base) {
            // El producto existe pero no es "sugeribles" (servicio, bloqueado)
            // o no tiene principio activo determinable: respondemos vacío, no error.
            return response()->json([
                'base'        => ['id' => $productId],
                'resoluble'   => false,
                'sustitutos'  => [],
                'mas_baratos' => [],
            ]);
        }

        $equivalentes = $this->equivalentsOf($base, $index);

        // En stock (para sustituir un quiebre): más barato primero, luego genérico.
        $enStock = array_values(array_filter($equivalentes, fn ($p) => $p['stock'] > 0));
        usort($enStock, function ($a, $b) {
            return [$a['price'], $b['es_generico'], $b['stock']]
                <=> [$b['price'], $a['es_generico'], $a['stock']];
        });

        $basePrice = (float) $base['price'];
        $masBaratos = array_values(array_filter(
            $enStock,
            fn ($p) => $basePrice > 0 && $p['price'] < $basePrice
        ));

        return response()->json([
            'base'        => $this->present($base, $basePrice),
            'resoluble'   => true,
            'criterio'    => $base['firma_legible'],
            'sustitutos'  => array_map(fn ($p) => $this->present($p, $basePrice), array_slice($enStock, 0, $limit)),
            'mas_baratos' => array_map(fn ($p) => $this->present($p, $basePrice), array_slice($masBaratos, 0, $limit)),
        ]);
    }

    /** Detalle para la vista independiente: equivalentes de un producto. */
    public function product(Request $request, $id)
    {
        if ($g = $this->microGuard(self::SLUG, self::APP_NAME)) return $g;

        $request->merge(['product_id' => (int) $id]);
        return $this->suggest($request);
    }

    /**
     * Resumen para la vista independiente: cuántos productos tienen alternativa
     * más barata en stock y cuántos quiebres tienen sustituto disponible.
     */
    public function overview(Request $request)
    {
        if ($g = $this->microGuard(self::SLUG, self::APP_NAME)) return $g;

        $index = $this->buildIndex();
        $productos = $index['by_id'];

        $conAlternativaBarata = [];
        $quiebresConSustituto = [];

        foreach ($productos as $p) {
            $equivalentes = $this->equivalentsOf($p, $index);
            $enStock = array_filter($equivalentes, fn ($q) => $q['stock'] > 0);
            if (empty($enStock)) continue;

            if ((float) $p['stock'] > 0 && (float) $p['price'] > 0) {
                $masBarato = null;
                foreach ($enStock as $q) {
                    if ($q['price'] < (float) $p['price'] && (! $masBarato || $q['price'] < $masBarato['price'])) {
                        $masBarato = $q;
                    }
                }
                if ($masBarato) {
                    $ahorro = round((float) $p['price'] - (float) $masBarato['price'], 2);
                    $conAlternativaBarata[] = [
                        'producto'      => $p['name'],
                        'product_id'    => $p['id'],
                        'precio'        => round((float) $p['price'], 2),
                        'alternativa'   => $masBarato['name'],
                        'alt_id'        => $masBarato['id'],
                        'precio_alt'    => round((float) $masBarato['price'], 2),
                        'ahorro'        => $ahorro,
                        'ahorro_pct'    => (float) $p['price'] > 0 ? round($ahorro / (float) $p['price'] * 100, 1) : null,
                        'principio'     => $p['principio_display'],
                    ];
                }
            }

            if ((float) $p['stock'] <= 0) {
                $sust = null;
                foreach ($enStock as $q) {
                    if (! $sust || $q['price'] < $sust['price']) $sust = $q;
                }
                if ($sust) {
                    $quiebresConSustituto[] = [
                        'producto'    => $p['name'],
                        'product_id'  => $p['id'],
                        'sustituto'   => $sust['name'],
                        'sust_id'     => $sust['id'],
                        'precio_sust' => round((float) $sust['price'], 2),
                        'stock_sust'  => (int) $sust['stock'],
                        'principio'   => $p['principio_display'],
                    ];
                }
            }
        }

        usort($conAlternativaBarata, fn ($a, $b) => $b['ahorro'] <=> $a['ahorro']);
        usort($quiebresConSustituto, fn ($a, $b) => strcmp($a['producto'], $b['producto']));

        return response()->json([
            'resumen' => [
                'productos_evaluados'        => count($productos),
                'con_alternativa_mas_barata' => count($conAlternativaBarata),
                'quiebres_con_sustituto'     => count($quiebresConSustituto),
                'catalogo_digemid_cargado'   => $index['digemid_cargado'],
            ],
            'alternativas_baratas' => array_slice($conAlternativaBarata, 0, 50),
            'quiebres_sustituibles' => array_slice($quiebresConSustituto, 0, 50),
        ]);
    }

    // ── Motor de equivalencias ──────────────────────────────────────────────────

    /**
     * Construye (y cachea por empresa) el índice de productos "sugeribles" con
     * su firma de equivalencia. Un producto participa solo si se le puede
     * determinar el principio activo.
     *
     * Firma = (clave de principio activo) | (concentración normalizada) | (forma
     * normalizada). Un producto con digemid_code obtiene DOS claves de principio
     * activo —la del conjunto de DCI (autoritativa) y la del texto del IFA— para
     * poder emparejar tanto con otros codificados como con productos del
     * inventario que solo traen el principio en texto. Dos productos son
     * equivalentes si comparten al menos una firma.
     */
    private function buildIndex(): array
    {
        $cid = $this->companyId();
        return Cache::remember("equivalencias:index:" . self::INDEX_VER . ":{$cid}", self::INDEX_TTL, function () use ($cid) {
            $rows = $this->fetchSellableProducts($cid);

            // Mapa digemid_code → [ids DCI], y datos limpios de concent/forma.
            // OJO: en la práctica el campo digemid_code de algunas boticas viene
            // contaminado con texto (mala importación); solo es utilizable si es
            // numérico. Lo no-numérico se ignora y cae al parseo por nombre.
            $codes = array_values(array_unique(array_filter(array_map(
                fn ($r) => $this->numericCode($r->digemid_code),
                $rows
            ))));
            [$dciMap, $digemidMeta, $digemidCargado] = $this->loadDigemid($codes);

            $byId = [];
            $bySig = []; // firma → [product_id, ...]
            foreach ($rows as $r) {
                $sigs = [];
                $principioDisplay = null;
                $esGenerico = false;

                $code = $this->numericCode($r->digemid_code);

                // Concentración y forma: preferimos las del catálogo DIGEMID
                // (limpias) cuando el producto está codificado; luego las
                // columnas del producto; y si están vacías, las extraemos del
                // NOMBRE (las boticas suelen escribir dosis y forma ahí:
                // "DOLOMOL 1G TABL. X 100"). Si aun así no hay dosis+forma, el
                // producto no participa: nunca se adivina una equivalencia.
                if ($code && isset($digemidMeta[$code])) {
                    $concentSrc = $digemidMeta[$code]['concentracion'];
                    $formaSrc   = $digemidMeta[$code]['forma'];
                } else {
                    $concentSrc = $r->concentration ?: $this->parseConcentFromName($r->name);
                    $formaSrc   = $r->pharmaceutical_form ?: $this->parseFormFromName($r->name);
                }
                $concent = $this->normConcent($concentSrc);
                $forma   = $this->normForm($formaSrc);

                if ($code && ! empty($dciMap[$code])) {
                    $ids = $dciMap[$code];
                    $sigs[] = 'dci:' . implode('-', $ids) . '|' . $concent . '|' . $forma;
                    // Puente por texto del IFA para emparejar con no codificados.
                    $ifaTxt = $this->normActive($digemidMeta[$code]['ifa'] ?? '');
                    if ($ifaTxt !== '') {
                        $sigs[] = 'txt:' . $ifaTxt . '|' . $concent . '|' . $forma;
                    }
                    $principioDisplay = $digemidMeta[$code]['ifa'] ?? null;
                    $esGenerico = (bool) ($digemidMeta[$code]['es_generico'] ?? false);
                } else {
                    // Sin código DIGEMID: principio activo desde campos locales.
                    $activeTxt = $this->normActive($r->chemical_compound ?: $r->generic_name ?: '');
                    if ($activeTxt === '' || $concent === '' || $forma === '') {
                        // No se puede determinar equivalencia con seguridad → no participa.
                        continue;
                    }
                    $sigs[] = 'txt:' . $activeTxt . '|' . $concent . '|' . $forma;
                    $principioDisplay = $r->chemical_compound ?: $r->generic_name;
                }

                if (empty($sigs)) continue;

                $rec = [
                    'id'                => (int) $r->id,
                    'name'              => $r->name,
                    'price'             => (float) $r->price,
                    'cost'              => (float) ($r->cost ?? 0),
                    'stock'             => (float) $r->stock,
                    'presentation'      => $r->presentation,
                    'manufacturer'      => $r->manufacturer,
                    'digemid_code'      => $code,
                    'concentracion'     => $concentSrc,
                    'forma'             => $formaSrc,
                    'principio_display' => $principioDisplay,
                    'es_generico'       => $esGenerico,
                    'prescription_required' => (bool) ($r->prescription_required ?? false),
                    'controlled'        => (bool) ($r->controlled ?? false),
                    'firmas'            => $sigs,
                    'firma_legible'     => trim(($principioDisplay ?: '¿?') . ' · ' . ($concentSrc ?: 's/c') . ' · ' . ($formaSrc ?: 's/f')),
                ];
                $byId[$rec['id']] = $rec;
                foreach ($sigs as $s) {
                    $bySig[$s][] = $rec['id'];
                }
            }

            return [
                'by_id'           => $byId,
                'by_sig'          => $bySig,
                'digemid_cargado' => $digemidCargado,
            ];
        });
    }

    /** Equivalentes de un producto dentro del índice (excluye el propio). */
    private function equivalentsOf(array $base, array $index): array
    {
        $ids = [];
        foreach ($base['firmas'] as $s) {
            foreach ($index['by_sig'][$s] ?? [] as $pid) {
                if ($pid !== $base['id']) $ids[$pid] = true;
            }
        }
        $out = [];
        foreach (array_keys($ids) as $pid) {
            if (isset($index['by_id'][$pid])) $out[] = $index['by_id'][$pid];
        }
        return $out;
    }

    /** Productos vendibles de la empresa (excluye servicios y bloqueados DIGEMID). */
    private function fetchSellableProducts(int $cid): array
    {
        $cols = ['id', 'name', 'price', 'cost', 'stock', 'presentation', 'manufacturer',
                 'digemid_code', 'concentration', 'pharmaceutical_form', 'generic_name',
                 'chemical_compound', 'status'];
        foreach (['prescription_required', 'controlled', 'is_service', 'sale', 'digemid_alert'] as $opt) {
            if (Schema::hasColumn('products', $opt)) $cols[] = $opt;
        }

        $q = DB::table('products')->where('company_id', $cid)->select($cols);

        // Excluir bloqueados DIGEMID (no se pueden vender).
        $q->where(function ($w) {
            $w->whereNull('status')->orWhere('status', '!=', 'digemid');
        });
        // Y los dados de baja/fusionados: no se sugiere lo que ya no existe.
        $q->whereRaw(ProductoVigente::sql('products'));
        if (Schema::hasColumn('products', 'digemid_alert')) {
            $q->where(function ($w) {
                $w->whereNull('digemid_alert')->orWhere('digemid_alert', false);
            });
        }
        // Excluir servicios / placeholders con stock ficticio.
        $q->where(function ($w) {
            $w->whereNull('stock')->orWhere('stock', '<', 100000);
        });
        if (Schema::hasColumn('products', 'is_service')) {
            $q->where(function ($w) {
                $w->whereNull('is_service')->orWhere('is_service', false);
            });
        }
        $q->where('name', 'not ilike', 'SERVICIO%')
          ->where('name', 'not ilike', 'DELIVERY%')
          ->where('name', 'not ilike', '%RETIRO DE YAPE%');

        return $q->get()->all();
    }

    /**
     * Carga del catálogo DIGEMID para los códigos presentes en el inventario.
     * @return array{0: array<string,int[]>, 1: array<string,array>, 2: bool}
     */
    private function loadDigemid(array $codes): array
    {
        if (empty($codes) || ! Schema::hasTable('digemid_productos')
            || ! Schema::hasTable('digemid_producto_principio_activo')) {
            return [[], [], false];
        }

        $dciMap = [];
        DB::table('digemid_producto_principio_activo')
            ->whereIn('producto_codigo', $codes)
            ->orderBy('principio_activo_id')
            ->get()
            ->each(function ($r) use (&$dciMap) {
                $dciMap[(string) $r->producto_codigo][] = (int) $r->principio_activo_id;
            });
        foreach ($dciMap as $k => $ids) {
            $u = array_values(array_unique($ids));
            sort($u);
            $dciMap[$k] = $u;
        }

        $meta = [];
        DB::table('digemid_productos')
            ->whereIn('codigo', $codes)
            ->get(['codigo', 'concentracion', 'forma_farmaceutica', 'ifa_raw', 'es_generico'])
            ->each(function ($r) use (&$meta) {
                $meta[(string) $r->codigo] = [
                    'concentracion' => $r->concentracion,
                    'forma'         => $r->forma_farmaceutica,
                    'ifa'           => $r->ifa_raw,
                    'es_generico'   => (bool) $r->es_generico,
                ];
            });

        return [$dciMap, $meta, true];
    }

    // ── Normalización ─────────────────────────────────────────────────────────────

    /**
     * Extrae la dosis del nombre: primer token tipo "500 mg", "1 g",
     * "100 mg/ml", "250mg/5ml", "0.1 %". Devuelve '' si no encuentra —y
     * entonces el producto no participa, para no equiparar dosis distintas.
     */
    private function parseConcentFromName(?string $name): string
    {
        if (! $name) return '';
        $n = Str::upper(Str::ascii($name));
        if (preg_match('/\d+(?:[.,]\d+)?\s?(?:MG|MCG|UI|G|%)(?:\s?\/\s?\d*(?:[.,]\d+)?\s?ML)?/', $n, $m)) {
            return $m[0];
        }
        return '';
    }

    /** Extrae la forma farmacéutica del nombre por palabra clave. '' si no hay. */
    private function parseFormFromName(?string $name): string
    {
        if (! $name) return '';
        $n = ' ' . Str::upper(Str::ascii($name)) . ' ';
        // Orden: primero las formas más específicas. Se compara por token.
        $map = [
            'TABLETA' => ['TABLETA', 'TABLETAS', 'TAB', 'TABL', 'COMPRIMIDO', 'COMPRIMIDOS', 'GRAGEA', 'GRAGEAS'],
            'CAPSULA' => ['CAPSULA', 'CAPSULAS', 'CAP', 'CAPS'],
            'JARABE' => ['JARABE', 'JBE'],
            'SUSPENSION' => ['SUSPENSION', 'SUSP'],
            'GOTAS' => ['GOTAS', 'GOTERO'],
            'INYECTABLE' => ['INYECTABLE', 'INY', 'AMPOLLA', 'AMPOLLAS', 'AMP', 'VIAL'],
            'CREMA' => ['CREMA'],
            'UNGUENTO' => ['UNGUENTO'],
            'GEL' => ['GEL'],
            'LOCION' => ['LOCION'],
            'OVULO' => ['OVULO', 'OVULOS'],
            'SUPOSITORIO' => ['SUPOSITORIO', 'SUPOSITORIOS'],
            'AEROSOL' => ['AEROSOL', 'SPRAY', 'INHALADOR'],
            'PARCHE' => ['PARCHE', 'PARCHES'],
            'SOLUCION' => ['SOLUCION'],
            'POLVO' => ['POLVO'],
            'JALEA' => ['JALEA'],
        ];
        foreach ($map as $canon => $keys) {
            foreach ($keys as $k) {
                if (strpos($n, ' ' . $k . ' ') !== false) return $canon;
            }
        }
        return '';
    }

    /** Devuelve el digemid_code solo si es numérico (bigint válido); si no, null. */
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
        // Ordena los principios de una combinación para que "A + B" == "B + A".
        $parts = array_filter(array_map('trim', explode('+', $s)));
        $parts = array_map(fn ($p) => preg_replace('/\s+/', ' ', trim($p)), $parts);
        sort($parts);
        return implode('+', $parts);
    }

    private function normConcent(?string $s): string
    {
        if (! $s) return '';
        $s = Str::upper(Str::ascii($s));
        return preg_replace('/\s+/', '', $s);
    }

    /**
     * Normaliza la forma farmacéutica: quita calificativos que no cambian la
     * intercambiabilidad (recubierta, blanda…) y unifica sinónimos claros.
     * NO fusiona formas distintas (tableta ≠ cápsula ≠ jarabe).
     */
    private function normForm(?string $s): string
    {
        if (! $s) return '';
        $s = Str::upper(Str::ascii($s));
        $s = preg_replace('/[^A-Z ]/', ' ', $s);
        $drop = ['RECUBIERTA', 'RECUBIERTO', 'PELICULA', 'BLANDA', 'DURA', 'RANURADA',
                 'CON', 'DE', 'LIBERACION', 'MODIFICADA', 'PROLONGADA'];
        $words = array_filter(array_map('trim', explode(' ', $s)), fn ($w) => $w !== '' && ! in_array($w, $drop, true));
        $syn = ['COMPRIMIDO' => 'TABLETA', 'COMPRIMIDOS' => 'TABLETA', 'TABLET' => 'TABLETA',
                'TABLETAS' => 'TABLETA', 'CAPSULAS' => 'CAPSULA', 'GRAGEA' => 'TABLETA'];
        $words = array_map(fn ($w) => $syn[$w] ?? $w, $words);
        sort($words);
        return implode(' ', $words);
    }

    // ── Presentación ──────────────────────────────────────────────────────────────

    private function present(array $p, float $basePrice): array
    {
        $price = (float) $p['price'];
        $ahorro = $basePrice > 0 ? round($basePrice - $price, 2) : null;
        return [
            'id'            => $p['id'],
            'name'          => $p['name'],
            'price'         => round($price, 2),
            'stock'         => (int) $p['stock'],
            'presentation'  => $p['presentation'] ?? null,
            'laboratorio'   => $p['manufacturer'] ?? null,
            'principio'     => $p['principio_display'] ?? null,
            'concentracion' => $p['concentracion'] ?? null,
            'forma'         => $p['forma'] ?? null,
            'es_generico'   => (bool) ($p['es_generico'] ?? false),
            'digemid_code'  => $p['digemid_code'] ?? null,
            'prescription_required' => (bool) ($p['prescription_required'] ?? false),
            'controlled'    => (bool) ($p['controlled'] ?? false),
            'ahorro'        => $ahorro,
            'ahorro_pct'    => ($basePrice > 0 && $ahorro !== null) ? round($ahorro / $basePrice * 100, 1) : null,
        ];
    }
}
