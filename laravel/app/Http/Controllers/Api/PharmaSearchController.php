<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Http\Controllers\Api\Concerns\MicroAppGate;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Schema;

/**
 * PharmaSearchController — microapp "Buscador Farmacéutico Interno".
 *
 * Buscador de mostrador para el personal de farmacia: se escribe el nombre
 * comercial, el principio activo, un código o una necesidad en lenguaje
 * natural, y se devuelve lo que HAY EN EL INVENTARIO de la empresa
 * (tenant-scoped por company_id), con stock por lote, vencimiento más próximo,
 * si requiere receta, y las alternativas con el mismo principio activo.
 *
 * Principios no negociables:
 *  1. Los productos SIEMPRE salen del SQL sobre el inventario real. La IA
 *     (opcional) solo traduce la necesidad del paciente a términos de búsqueda
 *     (principios activos / categorías). NUNCA inventa productos, ni genera
 *     dosis, indicaciones ni posología.
 *  2. Todo lo bloqueado por DIGEMID (lote observado/bloqueado, flag
 *     digemid_alert del producto o coincidencia con digemid_alerts) sale
 *     MARCADO y AL FINAL, nunca como sugerencia de venta.
 *  3. La respuesta siempre incluye el aviso de responsabilidad profesional.
 *
 * Gated por instalación en el MicroHub (403 si la app no está activa).
 */
class PharmaSearchController extends Controller
{
    use MicroAppGate;

    private const SLUG = 'pharma-search';
    private const APP_NAME = 'Buscador Farmacéutico Interno';

    /** Aviso sanitario fijo — viaja en toda respuesta del API. */
    private const AVISO = 'Esta herramienta solo muestra productos existentes en el inventario de la botica. '
        . 'No brinda consejo médico, indicaciones terapéuticas ni posología. '
        . 'La decisión final es responsabilidad del químico farmacéutico y no reemplaza la receta médica ni el criterio profesional.';

    /** Estados de lote que implican bloqueo sanitario. */
    private const LOT_BLOCKED_STATUS = ['digemid', 'bloqueado', 'bloqueada', 'blocked', 'observado', 'observada', 'cuarentena', 'retenido', 'rechazado'];
    private const LOT_BLOCKED_QUALITY = ['observado', 'observada', 'bloqueado', 'cuarentena', 'rechazado', 'no conforme'];

    private const MAX_RESULTS = 40;
    private const MAX_ALTERNATIVES = 24;

    // ── Endpoints ───────────────────────────────────────────────────────────

    /**
     * GET /search?q=&modo=texto|natural
     */
    public function search(Request $request)
    {
        if ($g = $this->microGuard(self::SLUG, self::APP_NAME)) return $g;
        $cid = $this->companyId();

        $q = trim((string) $request->query('q', ''));
        $modo = $request->query('modo') === 'natural' ? 'natural' : 'texto';

        if (mb_strlen($q) < 2) {
            return response()->json([
                'consulta'      => $q,
                'modo'          => $modo,
                'interpretacion'=> null,
                'resultados'    => [],
                'alternativas'  => [],
                'bloqueados'    => [],
                'ai'            => false,
                'mensaje'       => 'Escribe al menos 2 caracteres para buscar.',
                'aviso'         => self::AVISO,
            ]);
        }

        // 1) Términos de búsqueda. En modo natural la IA traduce la necesidad
        //    del paciente a principios activos / categorías; si no hay clave o
        //    falla, se degrada limpiamente a búsqueda por texto.
        $interpretacion = null;
        $ai = false;
        $terminos = $this->textTerms($q);

        if ($modo === 'natural') {
            $interpretacion = $this->interpretarNecesidad($q);
            if ($interpretacion) {
                $ai = true;
                $deIa = array_merge(
                    (array) ($interpretacion['principios_activos'] ?? []),
                    (array) ($interpretacion['categorias'] ?? [])
                );
                $deIa = $this->cleanTerms($deIa);
                if ($deIa) {
                    // Los términos de la IA van primero (son los más específicos),
                    // pero se conserva el texto original como respaldo.
                    $terminos = array_values(array_unique(array_merge($deIa, $terminos)));
                }
            }
        }

        // 2) Búsqueda REAL contra el inventario.
        $rows = $this->buscarProductos($cid, $terminos, self::MAX_RESULTS);

        // Si la frase completa no dio nada, se reintenta palabra por palabra.
        if (! $rows && count($terminos) === 1) {
            $sueltos = $this->cleanTerms(preg_split('/\s+/u', $q) ?: []);
            if ($sueltos) {
                $rows = $this->buscarProductos($cid, $sueltos, self::MAX_RESULTS);
            }
        }

        $items = $this->hidratar($cid, $rows);

        // 3) Alternativas: mismo principio activo, otros productos del inventario.
        $principios = [];
        foreach ($items as $it) {
            if ($it['principio_activo']) $principios[] = $it['principio_activo'];
        }
        if ($interpretacion) {
            foreach ($this->cleanTerms((array) ($interpretacion['principios_activos'] ?? [])) as $p) {
                $principios[] = $p;
            }
        }
        $idsEncontrados = array_column($items, 'id');
        $altRows = $this->buscarAlternativas($cid, $principios, $idsEncontrados, self::MAX_ALTERNATIVES);
        $alternativas = $this->hidratar($cid, $altRows);

        // 4) Separar bloqueados: nunca se ofrecen como venta, van al final.
        [$resultados, $bloqueados] = $this->separarBloqueados($items);
        [$alternativas, $altBloqueadas] = $this->separarBloqueados($alternativas);
        foreach ($altBloqueadas as $b) {
            $bloqueados[] = $b;
        }

        // Alternativas ordenadas por disponibilidad y luego por precio (para
        // poder ofrecer el sustituto más barato que sí está en stock).
        usort($alternativas, function ($a, $b) {
            $sa = $a['stock'] > 0 ? 0 : 1;
            $sb = $b['stock'] > 0 ? 0 : 1;
            if ($sa !== $sb) return $sa <=> $sb;
            if ($sa === 0 && $a['precio'] !== $b['precio']) return $a['precio'] <=> $b['precio'];
            return $b['stock'] <=> $a['stock'];
        });

        return response()->json([
            'consulta'       => $q,
            'modo'           => $modo,
            'interpretacion' => $interpretacion ? [
                'principios_activos' => $this->cleanTerms((array) ($interpretacion['principios_activos'] ?? [])),
                'categorias'         => $this->cleanTerms((array) ($interpretacion['categorias'] ?? [])),
                'notas'              => (string) ($interpretacion['notas'] ?? ''),
                'terminos_usados'    => array_slice($terminos, 0, 8),
            ] : null,
            'resultados'   => array_values($resultados),
            'alternativas' => array_values($alternativas),
            'bloqueados'   => array_values($bloqueados),
            'ai'           => $ai,
            'total'        => count($resultados),
            'aviso'        => self::AVISO,
        ]);
    }

    /**
     * GET /product/{id} — ficha con lotes, stock, vencimientos y estado DIGEMID.
     */
    public function product(Request $request, $id)
    {
        if ($g = $this->microGuard(self::SLUG, self::APP_NAME)) return $g;
        $cid = $this->companyId();

        $row = DB::selectOne(
            'SELECT ' . $this->productColumns() . ' FROM products p WHERE p.company_id = ? AND p.id = ? LIMIT 1',
            [$cid, (int) $id]
        );
        if (! $row) {
            return response()->json(['message' => 'Producto no encontrado en tu inventario.'], 404);
        }

        $items = $this->hidratar($cid, [$row]);
        $ficha = $items[0] ?? null;

        // Equivalentes con el mismo principio activo (excluyendo el propio).
        $altRows = $this->buscarAlternativas(
            $cid,
            array_filter([$ficha['principio_activo'] ?? null]),
            [(int) $id],
            self::MAX_ALTERNATIVES
        );
        $alternativas = $this->hidratar($cid, $altRows);
        [$altOk, $altBloq] = $this->separarBloqueados($alternativas);

        return response()->json([
            'producto'     => $ficha,
            'alternativas' => array_values($altOk),
            'bloqueados'   => array_values($altBloq),
            'aviso'        => self::AVISO,
        ]);
    }

    // ── Búsqueda sobre el inventario ────────────────────────────────────────

    private function productColumns(): string
    {
        return 'p.id, p.name, p.presentation, p.generic_name, p.chemical_compound, p.concentration, '
            . 'p.pharmaceutical_form, p.manufacturer, p.therapeutic_group, p.atc_code, p.condition_sale, '
            . 'p.sanitary_registry, p.registry_status, p.prescription_required, p.controlled, '
            . 'p.digemid_alert, p.alert_code, p.digemid_code, p.code, p.barcode, p.lot, p.expiry, '
            . 'p.stock, p.min_stock, p.price, p.status';
    }

    /** Cláusula "producto vigente" tolerante al tipo real de la columna active. */
    private function activeSql(string $alias = 'p'): string
    {
        if (! Schema::hasColumn('products', 'active')) return '1=1';
        $a = $alias . '.';
        // active puede ser boolean o smallint según la migración; el cast a text
        // funciona para ambos sin reventar.
        return "({$a}active IS NULL OR {$a}active::text IN ('1','t','true','y'))";
    }

    /**
     * Búsqueda tolerante: ILIKE '%…%' sobre nombre, genérico, compuesto químico,
     * código y código de barras. Ordena por relevancia (coincidencia al inicio
     * del nombre) y luego por disponibilidad.
     */
    private function buscarProductos(int $cid, array $terminos, int $limit): array
    {
        $terminos = $this->cleanTerms($terminos);
        if (! $terminos) return [];
        $terminos = array_slice($terminos, 0, 6);

        $ors = [];
        $bind = [$cid];
        foreach ($terminos as $t) {
            $like = '%' . $t . '%';
            $ors[] = '(p.name ILIKE ? OR p.generic_name ILIKE ? OR p.chemical_compound ILIKE ? '
                . 'OR p.code ILIKE ? OR p.barcode ILIKE ? OR p.therapeutic_group ILIKE ?)';
            array_push($bind, $like, $like, $like, $like, $like, $like);
        }

        // Relevancia: el primer término pegando al inicio del nombre manda.
        $rel = 'CASE WHEN p.name ILIKE ? THEN 0 WHEN p.name ILIKE ? THEN 1 '
            . 'WHEN COALESCE(p.chemical_compound, p.generic_name) ILIKE ? THEN 2 ELSE 3 END';
        $primero = $terminos[0];
        $relBind = [$primero . '%', '%' . $primero . '%', '%' . $primero . '%'];

        $sql = 'SELECT ' . $this->productColumns() . ', ' . $rel . ' AS _rel
                FROM products p
                WHERE p.company_id = ?
                  AND ' . $this->activeSql('p') . '
                  AND ' . $this->notService('p') . '
                  AND (' . implode(' OR ', $ors) . ')
                ORDER BY _rel ASC, (COALESCE(p.stock,0) > 0) DESC, COALESCE(p.stock,0) DESC, p.name ASC
                LIMIT ' . (int) $limit;

        try {
            return DB::select($sql, array_merge($relBind, $bind));
        } catch (\Throwable $e) {
            Log::warning('PharmaSearch buscarProductos: ' . $e->getMessage());
            return [];
        }
    }

    /**
     * Alternativas/equivalentes: otros productos del inventario que comparten
     * principio activo, ordenados por stock disponible y precio.
     */
    private function buscarAlternativas(int $cid, array $principios, array $excluir, int $limit): array
    {
        $principios = $this->cleanTerms($principios);
        if (! $principios) return [];
        $principios = array_slice(array_values(array_unique($principios)), 0, 5);

        $ors = [];
        $bind = [$cid];
        foreach ($principios as $p) {
            $like = '%' . $p . '%';
            $ors[] = '(p.chemical_compound ILIKE ? OR p.generic_name ILIKE ? OR p.name ILIKE ?)';
            array_push($bind, $like, $like, $like);
        }

        $notIn = '';
        $excluir = array_values(array_unique(array_map('intval', $excluir)));
        if ($excluir) {
            $notIn = ' AND p.id NOT IN (' . implode(',', $excluir) . ')';
        }

        $sql = 'SELECT ' . $this->productColumns() . '
                FROM products p
                WHERE p.company_id = ?
                  AND ' . $this->activeSql('p') . '
                  AND ' . $this->notService('p') . '
                  AND (' . implode(' OR ', $ors) . ')' . $notIn . '
                ORDER BY (COALESCE(p.stock,0) > 0) DESC, COALESCE(p.stock,0) DESC, COALESCE(p.price,0) ASC
                LIMIT ' . (int) $limit;

        try {
            return DB::select($sql, $bind);
        } catch (\Throwable $e) {
            Log::warning('PharmaSearch buscarAlternativas: ' . $e->getMessage());
            return [];
        }
    }

    // ── Lotes, vencimientos y estado DIGEMID ────────────────────────────────

    /**
     * product_lots tiene columnas distintas según la instalación; se detectan
     * en caliente para no reventar en producción.
     */
    private function lotCols(): ?array
    {
        if (! Schema::hasTable('product_lots')) return null;

        $pick = function (array $cands) {
            foreach ($cands as $c) {
                if (Schema::hasColumn('product_lots', $c)) return $c;
            }
            return null;
        };

        $lot = $pick(['lot', 'lot_number', 'lote', 'batch']);
        $qty = $pick(['qty_available', 'stock', 'qty', 'quantity', 'cantidad']);
        $exp = $pick(['expiry_date', 'expiry', 'expiration_date', 'due_date', 'vencimiento']);

        if (! $lot && ! $qty && ! $exp) return null;

        return [
            'lot'     => $lot,
            'qty'     => $qty,
            'exp'     => $exp,
            'status'  => Schema::hasColumn('product_lots', 'status'),
            'quality' => Schema::hasColumn('product_lots', 'quality_status'),
            'company' => Schema::hasColumn('product_lots', 'company_id'),
        ];
    }

    /** Lotes por producto, ya normalizados y con su flag de bloqueo. */
    private function lotesDe(int $cid, array $ids): array
    {
        $out = [];
        if (! $ids) return $out;
        $c = $this->lotCols();
        if (! $c) return $out;

        $sel = ['pl.product_id AS product_id'];
        $sel[] = $c['lot'] ? "pl.{$c['lot']} AS lote" : 'NULL AS lote';
        $sel[] = $c['qty'] ? "pl.{$c['qty']} AS cantidad" : 'NULL AS cantidad';
        $sel[] = $c['exp'] ? "pl.{$c['exp']} AS vence" : 'NULL AS vence';
        $sel[] = $c['status'] ? 'pl.status AS estado' : "NULL AS estado";
        $sel[] = $c['quality'] ? 'pl.quality_status AS calidad' : "NULL AS calidad";

        $ids = array_values(array_unique(array_map('intval', $ids)));
        $where = 'pl.product_id IN (' . implode(',', $ids) . ')';
        $bind = [];
        if ($c['company']) {
            $where .= ' AND pl.company_id = ?';
            $bind[] = $cid;
        }
        $order = $c['exp'] ? "ORDER BY pl.{$c['exp']} ASC NULLS LAST" : 'ORDER BY pl.product_id ASC';

        try {
            $rows = DB::select('SELECT ' . implode(', ', $sel) . " FROM product_lots pl WHERE {$where} {$order} LIMIT 800", $bind);
        } catch (\Throwable $e) {
            Log::warning('PharmaSearch lotesDe: ' . $e->getMessage());
            return $out;
        }

        foreach ($rows as $r) {
            $estado = mb_strtolower(trim((string) ($r->estado ?? '')));
            $calidad = mb_strtolower(trim((string) ($r->calidad ?? '')));
            $bloq = ($estado !== '' && in_array($estado, self::LOT_BLOCKED_STATUS, true))
                || ($calidad !== '' && in_array($calidad, self::LOT_BLOCKED_QUALITY, true));

            $out[(int) $r->product_id][] = [
                'lote'      => $r->lote !== null ? (string) $r->lote : null,
                'cantidad'  => $r->cantidad !== null ? (float) $r->cantidad : null,
                'vence'     => $r->vence ? substr((string) $r->vence, 0, 10) : null,
                'dias'      => $r->vence ? $this->diasHasta((string) $r->vence) : null,
                'estado'    => $r->estado !== null ? (string) $r->estado : null,
                'calidad'   => $r->calidad !== null ? (string) $r->calidad : null,
                'bloqueado' => $bloq,
            ];
        }

        return $out;
    }

    /**
     * Alertas DIGEMID vigentes, para cruzar contra los productos hallados.
     * El cruce se hace en PHP porque el nombre del producto en la alerta es
     * texto libre (viene del PDF de DIGEMID) y no calza con un JOIN exacto.
     */
    private function alertasVigentes(): array
    {
        if (! Schema::hasTable('digemid_alerts')) return [];

        $cols = ['code', 'title', 'product', 'lot', 'affected_lot', 'source', 'status', 'blocked', 'published_at', 'type', 'severity'];
        $sel = [];
        foreach ($cols as $c) {
            $sel[] = Schema::hasColumn('digemid_alerts', $c) ? "a.{$c}" : "NULL AS {$c}";
        }

        $where = '1=1';
        $bind = [];
        if (Schema::hasColumn('digemid_alerts', 'company_id')) {
            $where .= ' AND (a.company_id IS NULL OR a.company_id = ?)';
            $bind[] = $this->companyId();
        }
        $order = Schema::hasColumn('digemid_alerts', 'published_at') ? 'ORDER BY a.published_at DESC NULLS LAST' : '';

        try {
            return DB::select('SELECT ' . implode(', ', $sel) . " FROM digemid_alerts a WHERE {$where} {$order} LIMIT 600", $bind);
        } catch (\Throwable $e) {
            Log::warning('PharmaSearch alertasVigentes: ' . $e->getMessage());
            return [];
        }
    }

    /** Normaliza texto para comparar nombres de producto (sin tildes ni ruido). */
    private function norm(?string $s): string
    {
        $s = mb_strtolower(trim((string) $s));
        $s = strtr($s, ['á' => 'a', 'é' => 'e', 'í' => 'i', 'ó' => 'o', 'ú' => 'u', 'ü' => 'u', 'ñ' => 'n']);
        $s = preg_replace('/[^a-z0-9 ]+/', ' ', $s);
        return trim(preg_replace('/\s+/', ' ', (string) $s));
    }

    /** Primeras palabras significativas de un nombre comercial. */
    private function marcaBase(?string $s): string
    {
        $n = $this->norm($s);
        if ($n === '') return '';
        $tok = preg_split('/\s+/', $n) ?: [];
        $tok = array_values(array_filter($tok, fn ($t) => mb_strlen($t) >= 4));
        return $tok ? $tok[0] : '';
    }

    /**
     * Enriquece las filas crudas: lotes, stock por lote, vencimiento más
     * próximo y evaluación de bloqueo sanitario.
     */
    private function hidratar(int $cid, array $rows): array
    {
        if (! $rows) return [];

        $ids = array_map(fn ($r) => (int) $r->id, $rows);
        $lotesPorProducto = $this->lotesDe($cid, $ids);
        $alertas = $this->alertasVigentes();

        $items = [];
        foreach ($rows as $r) {
            $lotes = $lotesPorProducto[(int) $r->id] ?? [];

            $stockLotes = 0.0;
            $stockBloqueado = 0.0;
            $proximo = null;
            $hayLoteBloqueado = false;

            foreach ($lotes as $l) {
                $cant = (float) ($l['cantidad'] ?? 0);
                if ($l['bloqueado']) {
                    $hayLoteBloqueado = true;
                    $stockBloqueado += max(0, $cant);
                    continue; // el stock bloqueado NO es stock vendible
                }
                $stockLotes += max(0, $cant);
                if ($cant > 0 && $l['vence'] && ($proximo === null || $l['vence'] < $proximo)) {
                    $proximo = $l['vence'];
                }
            }

            // Sin lotes cargados, el vencimiento del maestro es el respaldo.
            if ($proximo === null && ! empty($r->expiry)) {
                $proximo = substr((string) $r->expiry, 0, 10);
            }

            $motivos = [];
            if ($hayLoteBloqueado) {
                $motivos[] = 'Tiene lotes observados o bloqueados por DIGEMID en el sistema.';
            }
            if ($this->truthy($r->digemid_alert ?? null)) {
                $motivos[] = 'El producto está marcado con alerta DIGEMID'
                    . (! empty($r->alert_code) ? ' (' . $r->alert_code . ')' : '') . '.';
            }
            $estadoReg = mb_strtolower((string) ($r->registry_status ?? ''));
            if ($estadoReg !== '' && preg_match('/(suspend|cancel|vencid|no vigente|inactiv)/', $estadoReg)) {
                $motivos[] = 'Registro sanitario en estado "' . $r->registry_status . '".';
            }

            $alertaMatch = $this->matchAlerta($r, $alertas, $lotes);
            if ($alertaMatch) {
                $motivos[] = 'Coincide con la alerta DIGEMID ' . ($alertaMatch['codigo'] ?: 's/c')
                    . ($alertaMatch['lote'] ? ' (lote ' . $alertaMatch['lote'] . ')' : '') . '.';
            }

            $principio = trim((string) ($r->chemical_compound ?: $r->generic_name ?: ''));

            $items[] = [
                'id'                  => (int) $r->id,
                'nombre'              => (string) $r->name,
                'principio_activo'    => $principio !== '' ? $principio : null,
                'concentracion'       => $r->concentration ?: null,
                'forma'               => $r->pharmaceutical_form ?: null,
                'presentacion'        => $r->presentation ?: null,
                'laboratorio'         => $r->manufacturer ?: null,
                'grupo_terapeutico'   => $r->therapeutic_group ?: null,
                'atc'                 => $r->atc_code ?: null,
                'codigo'              => $r->code ?: null,
                'codigo_barras'       => $r->barcode ?: null,
                'registro_sanitario'  => $r->sanitary_registry ?: null,
                'estado_registro'     => $r->registry_status ?: null,
                'condicion_venta'     => $r->condition_sale ?: null,
                'receta'              => $this->truthy($r->prescription_required ?? null),
                'controlado'          => $this->truthy($r->controlled ?? null),
                'precio'              => round((float) ($r->price ?? 0), 2),
                'stock'               => (float) ($r->stock ?? 0),
                'stock_lotes'         => $stockLotes,
                'stock_bloqueado'     => $stockBloqueado,
                'stock_minimo'        => $r->min_stock !== null ? (float) $r->min_stock : null,
                'vence_proximo'       => $proximo,
                'dias_para_vencer'    => $proximo ? $this->diasHasta($proximo) : null,
                'lotes'               => $lotes,
                'bloqueado'           => count($motivos) > 0,
                'motivos_bloqueo'     => $motivos,
                'alerta'              => $alertaMatch,
            ];
        }

        return $items;
    }

    /** Cruza un producto con las alertas DIGEMID (por código, nombre o lote). */
    private function matchAlerta($r, array $alertas, array $lotes): ?array
    {
        if (! $alertas) return null;

        $nombreNorm = $this->norm($r->name ?? '');
        $marca = $this->marcaBase($r->name ?? '');
        $codigos = array_filter([
            mb_strtolower(trim((string) ($r->digemid_code ?? ''))),
            mb_strtolower(trim((string) ($r->alert_code ?? ''))),
        ]);
        $misLotes = [];
        foreach ($lotes as $l) {
            if (! empty($l['lote'])) $misLotes[] = mb_strtoupper(trim((string) $l['lote']));
        }
        if (! empty($r->lot)) $misLotes[] = mb_strtoupper(trim((string) $r->lot));

        foreach ($alertas as $a) {
            // Alertas ya resueltas/descartadas no bloquean.
            $estado = mb_strtolower((string) ($a->status ?? ''));
            if (in_array($estado, ['resuelta', 'resuelto', 'descartada', 'descartado', 'cerrada', 'cerrado'], true)) {
                continue;
            }

            $hit = false;

            $codeAlerta = mb_strtolower(trim((string) ($a->code ?? '')));
            if ($codeAlerta !== '' && in_array($codeAlerta, $codigos, true)) {
                $hit = true;
            }

            if (! $hit) {
                $prodAlerta = $this->norm($a->product ?? '');
                $marcaAlerta = $this->marcaBase($a->product ?? '');
                if ($prodAlerta !== '' && $nombreNorm !== '') {
                    if (str_contains($nombreNorm, $prodAlerta) || str_contains($prodAlerta, $nombreNorm)) {
                        $hit = true;
                    } elseif ($marca !== '' && $marcaAlerta !== '' && $marca === $marcaAlerta) {
                        // Misma marca: solo cuenta si además calza el lote, para
                        // no bloquear medio inventario por un nombre genérico.
                        $loteAlerta = mb_strtoupper(trim((string) ($a->affected_lot ?: $a->lot ?: '')));
                        $hit = $loteAlerta !== '' && in_array($loteAlerta, $misLotes, true);
                    }
                }
            }

            if (! $hit) continue;

            return [
                'codigo'    => $a->code ?: null,
                'titulo'    => $a->title ?: null,
                'producto'  => $a->product ?: null,
                'lote'      => $a->affected_lot ?: ($a->lot ?: null),
                'tipo'      => $a->type ?: null,
                'severidad' => $a->severity ?: 'alta',
                'fuente'    => $a->source ?: 'DIGEMID',
                'fecha'     => $a->published_at ? substr((string) $a->published_at, 0, 10) : null,
            ];
        }

        return null;
    }

    /** Devuelve [vendibles, bloqueados] — los bloqueados nunca se sugieren. */
    private function separarBloqueados(array $items): array
    {
        $ok = [];
        $bloq = [];
        foreach ($items as $it) {
            if ($it['bloqueado']) $bloq[] = $it;
            else $ok[] = $it;
        }
        return [$ok, $bloq];
    }

    // ── Utilidades ──────────────────────────────────────────────────────────

    private function truthy($v): bool
    {
        if (is_bool($v)) return $v;
        if ($v === null) return false;
        return in_array(mb_strtolower(trim((string) $v)), ['1', 't', 'true', 'y', 'si', 'sí'], true);
    }

    private function diasHasta(string $fecha): ?int
    {
        try {
            $d = new \DateTime(substr($fecha, 0, 10));
            $hoy = new \DateTime('today');
            return (int) $hoy->diff($d)->format('%r%a');
        } catch (\Throwable $e) {
            return null;
        }
    }

    /** Limpia y deduplica términos de búsqueda (mínimo 3 caracteres útiles). */
    private function cleanTerms(array $terms): array
    {
        $out = [];
        foreach ($terms as $t) {
            if (! is_string($t) && ! is_numeric($t)) continue;
            $t = trim(preg_replace('/\s+/u', ' ', (string) $t));
            // Se quitan comodines para que el usuario no rompa el LIKE.
            $t = str_replace(['%', '_'], ' ', $t);
            $t = trim($t);
            if (mb_strlen($t) < 3) continue;
            $k = mb_strtolower($t);
            if (isset($out[$k])) continue;
            $out[$k] = $t;
        }
        return array_values($out);
    }

    /** Términos base de una consulta de texto: la frase completa, tal cual. */
    private function textTerms(string $q): array
    {
        $q = trim($q);
        $terms = $this->cleanTerms([$q]);
        // Si es un código corto (2 caracteres), igual vale la pena buscarlo.
        if (! $terms && mb_strlen($q) >= 2) $terms = [$q];
        return $terms;
    }

    // ── IA: solo traduce la necesidad a términos de búsqueda ────────────────

    /**
     * Traduce una necesidad en lenguaje natural ("algo para la tos de un niño")
     * a principios activos y categorías con las que buscar EN EL INVENTARIO.
     *
     * La IA nunca devuelve productos, dosis ni indicaciones: solo vocabulario
     * farmacéutico para armar el SQL. Si no hay clave o falla, devuelve null y
     * el buscador cae a búsqueda por texto.
     */
    private function interpretarNecesidad(string $q): ?array
    {
        $prompt = "Eres un asistente de VOCABULARIO farmacéutico para un buscador de inventario de una botica peruana.\n"
            . "El personal de farmacia describió esta necesidad:\n\"" . str_replace('"', "'", mb_substr($q, 0, 400)) . "\"\n\n"
            . "Tu ÚNICA tarea es traducir esa necesidad a términos de búsqueda para consultar la base de datos de productos.\n"
            . "REGLAS ESTRICTAS:\n"
            . "- NO recomiendes productos ni marcas comerciales concretas.\n"
            . "- NO indiques dosis, posología, frecuencia, duración ni indicaciones terapéuticas.\n"
            . "- NO des consejo médico ni diagnóstico.\n"
            . "- Solo lista principios activos (DCI) y categorías/grupos terapéuticos plausibles, en español.\n"
            . "- Máximo 5 principios activos y 3 categorías.\n"
            . "- En 'notas' escribe como máximo una frase corta sobre a qué tipo de producto apunta la búsqueda, sin recomendar nada.\n\n"
            . "Responde SOLO un JSON válido con esta forma exacta:\n"
            . '{"principios_activos":["..."],"categorias":["..."],"notas":"..."}';

        $data = $this->askGeminiJson($prompt);
        if (! is_array($data)) return null;
        if (! isset($data['principios_activos']) && ! isset($data['categorias'])) return null;

        return [
            'principios_activos' => array_slice((array) ($data['principios_activos'] ?? []), 0, 5),
            'categorias'         => array_slice((array) ($data['categorias'] ?? []), 0, 3),
            'notas'              => mb_substr((string) ($data['notas'] ?? ''), 0, 220),
        ];
    }

    /**
     * Cadena de modelos igual que DigemidAlertController: modelo principal →
     * modelo de respaldo → clave de respaldo. Null si no hay clave o todo falla.
     * Nunca se registra ni se devuelve la API key.
     */
    private function askGeminiJson(string $prompt): ?array
    {
        $apiKey = (string) env('GEMINI_API_KEY', '');
        if ($apiKey === '') return null;

        $model         = env('GEMINI_MODEL', 'gemini-3.1-flash-lite');
        $fallbackModel = env('GEMINI_FALLBACK_MODEL', 'gemma-4-31b-it');

        $text = $this->callGeminiModel($model, $apiKey, $prompt)
             ?? $this->callGeminiModel($fallbackModel, $apiKey, $prompt);

        if (! $text) {
            $fallbackKey = env('GEMINI_API_KEY_FALLBACK');
            if ($fallbackKey) {
                $text = $this->callGeminiModel($model, (string) $fallbackKey, $prompt)
                     ?? $this->callGeminiModel($fallbackModel, (string) $fallbackKey, $prompt);
            }
        }
        if (! $text) return null;

        $text = preg_replace('/^```(?:json)?\s*/m', '', trim($text));
        $text = preg_replace('/\s*```$/m', '', (string) $text);
        $decoded = json_decode(trim((string) $text), true);
        return is_array($decoded) ? $decoded : null;
    }

    private function callGeminiModel(string $model, string $apiKey, string $prompt): ?string
    {
        try {
            $response = Http::timeout(20)
                ->withHeaders(['Content-Type' => 'application/json'])
                ->post(
                    "https://generativelanguage.googleapis.com/v1beta/models/{$model}:generateContent?key={$apiKey}",
                    [
                        'contents'         => [[
                            'role'  => 'user',
                            'parts' => [['text' => $prompt]],
                        ]],
                        'generationConfig' => [
                            'temperature'     => 0.1,
                            'maxOutputTokens' => 400,
                        ],
                    ]
                );

            if (! $response->successful()) {
                Log::warning("PharmaSearch Gemini model {$model} HTTP {$response->status()}");
                return null;
            }

            return $response->json('candidates.0.content.parts.0.text') ?: null;
        } catch (\Throwable $e) {
            Log::warning("PharmaSearch Gemini model {$model} exception: " . $e->getMessage());
            return null;
        }
    }
}
