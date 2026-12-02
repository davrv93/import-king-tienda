<?php

namespace App\Http\Controllers\Api;

use App\Domain\BusinessProfiles\BusinessProfile;
use App\Domain\Inventario\Dinero;
use App\Domain\Inventario\LoteException;
use App\Domain\Inventario\LoteFinanzas;
use App\Domain\Inventario\LoteOperaciones;
use App\Domain\Inventario\MotorPeps;
use App\Http\Controllers\Controller;
use App\Support\Permisos\Permisos;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Storage;
use Illuminate\Validation\Rule;

/**
 * Inventario por lotes de ingreso con PEPS (docs/PLAN_TRABAJO_LOTES_PEPS.md).
 *
 * Lecturas: permiso `lotes:ver` (o `lotes:gestionar`). Escrituras: `lotes:gestionar`.
 * El administrador puede todo. Las cifras salen de LoteFinanzas y las
 * escrituras de LoteOperaciones; aquí solo se valida, se autoriza y se responde.
 *
 * Las ventas NO se registran aquí: pasan por el POS, la tienda web o el bot
 * (SaleController), que ya llevan comprobante, caja y crédito, y que con el
 * rubro perfumería descuentan las capas en orden PEPS.
 */
class LoteIngresoController extends Controller
{
    private const MONEY = 'numeric|min:0|max:99999999';

    // ── Lecturas ────────────────────────────────────────────────────────────

    /** GET /lotes-ingreso — lotes con sus cifras, más el resumen para el tablero. */
    public function index(Request $r)
    {
        if ($res = $this->exigir($r, 'lotes:ver')) return $res;
        $r->validate([
            'estado' => 'nullable|in:pendiente,activo,agotado,cerrado',
            'q' => 'nullable|string|max:120',
            'desde' => 'nullable|date',
            'hasta' => 'nullable|date',
            'provider_id' => 'nullable|integer',
            'product_id' => 'nullable|integer',
        ]);
        $todos = $this->lotesQuery()->orderByDesc('fecha_ingreso')->orderByDesc('id')->get();
        $calc = LoteFinanzas::paraLotes($todos);

        $filtrados = $todos->filter(function ($l) use ($r, $calc) {
            $estado = $calc[$l->id]['metricas']['estado'] ?? $l->estado;
            if ($r->filled('estado') && $estado !== $r->input('estado')) return false;
            if ($r->filled('desde') && (string) $l->fecha_ingreso < $r->input('desde')) return false;
            if ($r->filled('hasta') && (string) $l->fecha_ingreso > $r->input('hasta')) return false;
            if ($r->filled('provider_id') && (int) $l->provider_id !== (int) $r->input('provider_id')) return false;
            if ($r->filled('product_id') && ! collect($calc[$l->id]['items'] ?? [])->contains('product_id', (int) $r->input('product_id'))) return false;
            if ($r->filled('q')) {
                $q = mb_strtolower($r->input('q'));
                $texto = mb_strtolower($l->codigo . ' ' . $l->nombre . ' ' . $l->proveedor_texto . ' ' . $l->documento_numero . ' '
                    . collect($calc[$l->id]['items'] ?? [])->pluck('producto')->implode(' '));
                if (! str_contains($texto, $q)) return false;
            }

            return true;
        });

        return response()->json([
            'resumen' => LoteFinanzas::resumen($calc, $todos),
            'lotes' => $filtrados->values()->map(fn ($l) => $this->lotePublico($l, $calc[$l->id] ?? null, false))->all(),
            'productos' => $this->rankingProductos($calc, $todos),
            'puede_gestionar' => $this->puede($r, 'lotes:gestionar'),
            'motivos' => LoteOperaciones::MOTIVOS,
            'tipos_gasto' => LoteOperaciones::TIPOS_GASTO,
        ]);
    }

    /** GET /lotes-ingreso/{id} — cabecera, cifras, perfumes, capas, gastos, ajustes, metas. */
    public function show(Request $r, $id)
    {
        if ($res = $this->exigir($r, 'lotes:ver')) return $res;
        $lote = $this->lotesQuery()->where('lotes_ingreso.id', (int) $id)->first();
        if (! $lote) return response()->json(['message' => 'Lote no encontrado.'], 404);
        $calc = LoteFinanzas::paraLotes(collect([$lote]))[$lote->id];

        $ajustes = DB::table('lote_ajustes as a')->join('products as p', 'p.id', '=', 'a.product_id')
            ->join('product_lots as pl', 'pl.id', '=', 'a.product_lot_id')
            ->where('a.lote_ingreso_id', $lote->id)->orderByDesc('a.id')
            ->get(['a.*', 'p.name as producto', 'pl.lot as capa'])
            ->map(fn ($a) => [
                'id' => $a->id, 'tipo' => $a->tipo, 'motivo' => $a->motivo,
                'motivo_texto' => $this->motivoTexto($a->tipo, $a->motivo),
                'producto' => $a->producto, 'product_id' => $a->product_id, 'capa' => $a->capa,
                'cantidad' => (int) $a->cantidad, 'stock_anterior' => $a->stock_anterior, 'cantidad_fisica' => $a->cantidad_fisica,
                'costo' => Dinero::s((int) $a->cantidad * Dinero::c($a->unit_cost)),
                'venta_perdida' => Dinero::s((int) $a->cantidad * Dinero::c($a->precio_esperado)),
                'fecha' => $a->fecha, 'observaciones' => $a->observaciones, 'tiene_evidencia' => (bool) $a->evidencia_path,
                'responsable' => $a->user_name, 'creado' => (string) $a->created_at,
                'anulado' => (bool) $a->anulado_at, 'motivo_anulacion' => $a->motivo_anulacion,
            ]);
        $gastos = DB::table('lote_gastos')->where('lote_ingreso_id', $lote->id)->orderByDesc('id')->get()
            ->map(fn ($g) => [
                'id' => $g->id, 'tipo' => $g->tipo, 'tipo_texto' => LoteOperaciones::TIPOS_GASTO[$g->tipo] ?? $g->tipo,
                'descripcion' => $g->descripcion, 'monto' => Dinero::s(Dinero::c($g->monto)), 'de_adquisicion' => (bool) $g->de_adquisicion,
                'fecha' => $g->fecha, 'responsable' => $g->user_name, 'anulado' => (bool) $g->anulado_at, 'motivo_anulacion' => $g->motivo_anulacion,
            ]);
        $metas = DB::table('lote_metas')->where('lote_ingreso_id', $lote->id)->orderBy('version')->get()
            ->map(fn ($m) => [
                'id' => $m->id, 'version' => (int) $m->version, 'inversion_esperada' => Dinero::s(Dinero::c($m->inversion_esperada)),
                'unidades' => (int) $m->unidades, 'venta_esperada' => Dinero::s(Dinero::c($m->venta_esperada)),
                'ganancia_esperada' => Dinero::s(Dinero::c($m->ganancia_esperada)), 'margen_esperado' => (float) $m->margen_esperado,
                'nota' => $m->nota, 'fecha' => (string) $m->created_at, 'detalle' => json_decode((string) $m->detalle_json, true) ?: [],
            ]);

        return response()->json($this->lotePublico($lote, $calc, true) + [
            'ajustes' => $ajustes,
            'gastos' => $gastos,
            'metas' => $metas,
            'puede_gestionar' => $this->puede($r, 'lotes:gestionar'),
            'motivos' => LoteOperaciones::MOTIVOS,
            'tipos_gasto' => LoteOperaciones::TIPOS_GASTO,
        ]);
    }

    /** GET /lotes-ingreso/{id}/movimientos */
    public function movimientos(Request $r, $id)
    {
        if ($res = $this->exigir($r, 'lotes:ver')) return $res;
        if (! $this->lotesQuery()->where('lotes_ingreso.id', (int) $id)->exists()) {
            return response()->json(['message' => 'Lote no encontrado.'], 404);
        }

        return response()->json(['movimientos' => LoteFinanzas::movimientos((int) $id)]);
    }

    /** GET /lotes-ingreso/kardex/{productId} — kardex valorizado PEPS del perfume. */
    public function kardex(Request $r, $productId)
    {
        if ($res = $this->exigir($r, 'lotes:ver')) return $res;
        $p = DB::table('products')->where('id', (int) $productId)->where('company_id', $this->companyId())->first(['id', 'name', 'barcode']);
        if (! $p) return response()->json(['message' => 'Producto no encontrado.'], 404);

        return response()->json(['producto' => $p] + LoteFinanzas::kardexProducto($this->companyId(), (int) $p->id));
    }

    /**
     * POST /lotes-ingreso/simular — vista previa calculada en el servidor, con
     * las mismas reglas que la operación real. No escribe nada.
     *   accion=venta    {items:[{product_id, cantidad, precio, descuento}]}
     *   accion=ingreso  {lote_id, product_id, cantidad, costo_unitario, precio_esperado, gasto_adicional}
     *   accion=merma | ajuste | devolucion_proveedor  {lote_id, product_id, cantidad | cantidad_fisica}
     */
    public function simular(Request $r)
    {
        if ($res = $this->exigir($r, 'lotes:ver')) return $res;
        $d = $r->validate([
            'accion' => 'required|in:venta,ingreso,merma,ajuste,devolucion_proveedor',
            'items' => 'array|max:50',
            'items.*.product_id' => 'required_with:items|integer',
            'items.*.cantidad' => 'required_with:items|integer|min:1|max:999999',
            'items.*.precio' => 'nullable|' . self::MONEY,
            'items.*.descuento' => 'nullable|' . self::MONEY,
            'lote_id' => 'nullable|integer',
            'product_id' => 'nullable|integer',
            'cantidad' => 'nullable|integer|min:0|max:999999',
            'cantidad_fisica' => 'nullable|integer|min:0|max:999999',
            'costo_unitario' => 'nullable|' . self::MONEY,
            'precio_esperado' => 'nullable|' . self::MONEY,
            'gasto_adicional' => 'nullable|' . self::MONEY,
        ]);

        return response()->json($d['accion'] === 'venta' ? $this->simularVenta($d['items'] ?? []) : $this->simularLote($d));
    }

    // ── Escrituras ──────────────────────────────────────────────────────────

    public function store(Request $r)
    {
        if ($res = $this->exigir($r, 'lotes:gestionar')) return $res;
        $d = $r->validate($this->reglasCabecera(true) + [
            'items' => 'array|max:300',
            'items.*.product_id' => 'required|integer',
            'items.*.cantidad' => 'required|integer|min:1|max:999999',
            'items.*.costo_unitario' => 'required|numeric|gt:0|max:99999999',
            'items.*.precio_esperado' => 'nullable|' . self::MONEY,
            'gastos' => 'array|max:50',
            'gastos.*.tipo' => ['required', Rule::in(array_keys(LoteOperaciones::TIPOS_GASTO))],
            'gastos.*.monto' => 'required|numeric|gt:0|max:99999999',
            'gastos.*.descripcion' => 'nullable|string|max:200',
            'gastos.*.de_adquisicion' => 'nullable|boolean',
        ]);

        return $this->ejecutar($r, 'crear_lote', function (LoteOperaciones $op) use ($d) {
            $id = $op->crear($d);

            return response()->json(['id' => $id, 'message' => 'Lote creado como borrador. Revísalo y confírmalo para que el stock entre al inventario.'], 201);
        });
    }

    public function update(Request $r, $id)
    {
        if ($res = $this->exigir($r, 'lotes:gestionar')) return $res;
        $d = $r->validate($this->reglasCabecera(false));

        return $this->ejecutar($r, 'editar_lote', function (LoteOperaciones $op) use ($id, $d) {
            $op->editarCabecera((int) $id, $d);

            return response()->json(['ok' => true]);
        });
    }

    public function confirmar(Request $r, $id)
    {
        if ($res = $this->exigir($r, 'lotes:gestionar')) return $res;

        return $this->ejecutar($r, 'confirmar_lote', function (LoteOperaciones $op) use ($id) {
            $op->confirmar((int) $id);

            return response()->json(['ok' => true, 'message' => 'Lote confirmado: el stock ya está disponible para vender.']);
        });
    }

    public function cerrar(Request $r, $id)
    {
        if ($res = $this->exigir($r, 'lotes:gestionar')) return $res;
        $r->validate(['nota' => 'nullable|string|max:255']);

        return $this->ejecutar($r, 'cerrar_lote', function (LoteOperaciones $op) use ($id, $r) {
            $op->cerrar((int) $id, $r->input('nota'));

            return response()->json(['ok' => true]);
        });
    }

    public function reabrir(Request $r, $id)
    {
        if ($res = $this->exigir($r, 'lotes:gestionar')) return $res;

        return $this->ejecutar($r, 'reabrir_lote', function (LoteOperaciones $op) use ($id) {
            $op->reabrir((int) $id);

            return response()->json(['ok' => true]);
        });
    }

    public function destroy(Request $r, $id)
    {
        if ($res = $this->exigir($r, 'lotes:gestionar')) return $res;

        return $this->ejecutar($r, 'descartar_lote', function (LoteOperaciones $op) use ($id) {
            $op->descartar((int) $id);

            return response()->json(['ok' => true]);
        });
    }

    /** POST /lotes-ingreso/{id}/stock — «Agregar stock» (capa nueva con su propio costo). */
    public function agregarStock(Request $r, $id)
    {
        if ($res = $this->exigir($r, 'lotes:gestionar')) return $res;
        $d = $r->validate([
            'product_id' => 'required|integer',
            'cantidad' => 'required|integer|min:1|max:999999',
            'costo_unitario' => 'required|numeric|gt:0|max:99999999',
            'precio_esperado' => 'nullable|' . self::MONEY,
            'fecha' => 'nullable|date|before_or_equal:today',
            'documento' => 'nullable|string|max:60',
            'gasto_adicional' => 'nullable|' . self::MONEY,
            'observaciones' => 'nullable|string|max:500',
            'actualizar_precio' => 'nullable|boolean',
        ]);

        return $this->ejecutar($r, 'agregar_stock', function (LoteOperaciones $op) use ($id, $d) {
            $capaId = $op->agregarStock((int) $id, $d);

            return response()->json(['ok' => true, 'capa_id' => $capaId], 201);
        });
    }

    public function editarCapa(Request $r, $id, $capaId)
    {
        if ($res = $this->exigir($r, 'lotes:gestionar')) return $res;
        $d = $r->validate([
            'cantidad' => 'nullable|integer|min:1|max:999999',
            'costo_unitario' => 'nullable|numeric|gt:0|max:99999999',
            'precio_esperado' => 'nullable|' . self::MONEY,
        ]);

        return $this->ejecutar($r, 'editar_capa', function (LoteOperaciones $op) use ($id, $capaId, $d) {
            $op->editarCapa((int) $id, (int) $capaId, $d);

            return response()->json(['ok' => true]);
        });
    }

    public function quitarCapa(Request $r, $id, $capaId)
    {
        if ($res = $this->exigir($r, 'lotes:gestionar')) return $res;

        return $this->ejecutar($r, 'quitar_capa', function (LoteOperaciones $op) use ($id, $capaId) {
            $op->quitarCapa((int) $id, (int) $capaId);

            return response()->json(['ok' => true]);
        });
    }

    /** POST /lotes-ingreso/{id}/ajustes — merma, corrección por conteo o devolución al proveedor. */
    public function ajustar(Request $r, $id)
    {
        if ($res = $this->exigir($r, 'lotes:gestionar')) return $res;
        $tipo = $r->input('tipo');
        $grupo = $tipo === 'correccion' ? 'correccion' : ($tipo === 'devolucion_proveedor' ? 'devolucion_proveedor' : 'merma');
        $d = $r->validate([
            'tipo' => 'required|in:merma,correccion,devolucion_proveedor',
            'product_id' => 'required|integer',
            'capa_id' => 'nullable|integer',
            'motivo' => ['required', Rule::in(array_keys(LoteOperaciones::MOTIVOS[$grupo]))],
            'cantidad' => 'required_unless:tipo,correccion|nullable|integer|min:1|max:999999',
            'cantidad_fisica' => 'required_if:tipo,correccion|nullable|integer|min:0|max:999999',
            'fecha' => 'nullable|date|before_or_equal:today',
            'observaciones' => ($tipo === 'correccion' ? 'required' : 'nullable') . '|string|max:500',
            'evidencia' => 'nullable|file|mimes:jpg,jpeg,png,webp,heic|max:8192',
        ], [
            'observaciones.required' => 'Explica el motivo de la corrección (por ejemplo: «conteo del 26-11 con Henrry»).',
        ]);
        if ($r->hasFile('evidencia')) {
            try {
                $ext = strtolower($r->file('evidencia')->getClientOriginalExtension() ?: 'jpg');
                $d['evidencia_path'] = Storage::putFileAs('lotes/' . $this->companyId() . '/' . (int) $id, $r->file('evidencia'), 'merma-' . now()->format('YmdHis') . '-' . bin2hex(random_bytes(3)) . '.' . $ext);
            } catch (\Throwable $e) {
                return response()->json(['message' => 'No se pudo guardar la foto de evidencia. Intenta de nuevo o regístralo sin foto.'], 422);
            }
        }
        unset($d['evidencia']);

        return $this->ejecutar($r, 'ajuste', function (LoteOperaciones $op) use ($id, $d) {
            $ids = $op->ajustar((int) $id, $d);

            return response()->json(['ok' => true, 'ajustes' => $ids], 201);
        });
    }

    public function evidencia(Request $r, $id, $ajusteId)
    {
        if ($res = $this->exigir($r, 'lotes:ver')) return $res;
        $a = DB::table('lote_ajustes')->where('id', (int) $ajusteId)->where('lote_ingreso_id', (int) $id)
            ->where('company_id', $this->companyId())->first();
        if (! $a || ! $a->evidencia_path) return response()->json(['message' => 'Sin evidencia.'], 404);
        try {
            // JSON con data URL: el cliente (apiFetch) lleva el token y la vista la muestra en un modal.
            $mime = Storage::mimeType($a->evidencia_path) ?: 'image/jpeg';

            return response()->json(['data_url' => 'data:' . $mime . ';base64,' . base64_encode(Storage::get($a->evidencia_path))]);
        } catch (\Throwable $e) {
            return response()->json(['message' => 'No se pudo leer la foto.'], 404);
        }
    }

    public function anularAjuste(Request $r, $id, $ajusteId)
    {
        if ($res = $this->exigir($r, 'lotes:gestionar')) return $res;
        $r->validate(['motivo' => 'required|string|min:3|max:255']);

        return $this->ejecutar($r, 'anular_ajuste', function (LoteOperaciones $op) use ($id, $ajusteId, $r) {
            $op->anularAjuste((int) $id, (int) $ajusteId, $r->input('motivo'));

            return response()->json(['ok' => true]);
        });
    }

    public function agregarGasto(Request $r, $id)
    {
        if ($res = $this->exigir($r, 'lotes:gestionar')) return $res;
        $d = $r->validate([
            'tipo' => ['required', Rule::in(array_keys(LoteOperaciones::TIPOS_GASTO))],
            'monto' => 'required|numeric|gt:0|max:99999999',
            'descripcion' => 'nullable|string|max:200',
            'de_adquisicion' => 'nullable|boolean',
            'fecha' => 'nullable|date|before_or_equal:today',
        ]);

        return $this->ejecutar($r, 'gasto', function (LoteOperaciones $op) use ($id, $d) {
            return response()->json(['ok' => true, 'id' => $op->agregarGasto((int) $id, $d)], 201);
        });
    }

    public function anularGasto(Request $r, $id, $gastoId)
    {
        if ($res = $this->exigir($r, 'lotes:gestionar')) return $res;
        $r->validate(['motivo' => 'required|string|min:3|max:255']);

        return $this->ejecutar($r, 'anular_gasto', function (LoteOperaciones $op) use ($id, $gastoId, $r) {
            $op->anularGasto((int) $id, (int) $gastoId, $r->input('motivo'));

            return response()->json(['ok' => true]);
        });
    }

    public function nuevaMeta(Request $r, $id)
    {
        if ($res = $this->exigir($r, 'lotes:gestionar')) return $res;
        $d = $r->validate(['nota' => 'nullable|string|max:255', 'ganancia_esperada' => 'nullable|numeric|min:-99999999|max:99999999']);

        return $this->ejecutar($r, 'nueva_meta', function (LoteOperaciones $op) use ($id, $d) {
            $mid = $op->nuevaMeta((int) $id, $d['nota'] ?? null, isset($d['ganancia_esperada']) ? (string) $d['ganancia_esperada'] : null);

            return response()->json(['ok' => true, 'id' => $mid], 201);
        });
    }

    // ── Internos ────────────────────────────────────────────────────────────

    /**
     * Corre la operación con idempotencia: si el cliente reenvía la misma
     * `idempotency_key` (doble toque, reintento tras un corte), se devuelve la
     * respuesta guardada y la operación NO se repite.
     */
    private function ejecutar(Request $r, string $operacion, \Closure $fn)
    {
        $clave = substr(trim((string) ($r->header('Idempotency-Key') ?: $r->input('idempotency_key', ''))), 0, 80);
        $cid = $this->companyId();
        if ($clave !== '') {
            $previa = DB::table('lote_idempotencia')->where('company_id', $cid)->where('clave', $clave)->first();
            if ($previa) {
                $cuerpo = json_decode((string) $previa->respuesta_json, true) ?: ['ok' => true];

                return response()->json($cuerpo + ['repetida' => true], 200);
            }
        }
        $op = new LoteOperaciones($cid, $this->branchId(), $r->user()->id ?? null, $r->user()->name ?? null, $r->ip());
        try {
            return DB::transaction(function () use ($fn, $op, $clave, $cid, $operacion) {
                $respuesta = $fn($op);
                if ($clave !== '') {
                    DB::table('lote_idempotencia')->insert([
                        'company_id' => $cid, 'clave' => $clave, 'operacion' => $operacion,
                        'respuesta_json' => json_encode($respuesta->getData(true), JSON_UNESCAPED_UNICODE),
                        'created_at' => now(), 'updated_at' => now(),
                    ]);
                }

                return $respuesta;
            });
        } catch (LoteException $e) {
            return response()->json(['message' => $e->getMessage()], $e->status());
        } catch (\Illuminate\Database\QueryException $e) {
            if ((string) ($e->errorInfo[0] ?? '') === '23505' && $clave !== '') {
                // Carrera: la misma operación entró dos veces a la vez y ganó la otra.
                $previa = DB::table('lote_idempotencia')->where('company_id', $cid)->where('clave', $clave)->first();
                if ($previa) {
                    return response()->json((json_decode((string) $previa->respuesta_json, true) ?: ['ok' => true]) + ['repetida' => true], 200);
                }
            }
            throw $e;
        }
    }

    private function simularVenta(array $items): array
    {
        $bloq = BusinessProfile::forTenant()->blockedLotStatuses();
        $lineas = []; $venta = 0; $costo = 0; $descuentos = 0; $faltantes = false;
        foreach ($items as $it) {
            $p = DB::table('products')->where('id', (int) $it['product_id'])->where('company_id', $this->companyId())->first(['id', 'name', 'price', 'stock']);
            if (! $p) continue;
            $cant = (int) $it['cantidad'];
            $precio = Dinero::c($it['precio'] ?? $p->price);
            $desc = Dinero::c($it['descuento'] ?? 0);
            $sim = MotorPeps::simularVenta((int) $p->id, $cant, $bloq);
            $importe = max(0, $cant * $precio - $desc);
            $venta += $importe; $costo += $sim['costo_centimos']; $descuentos += $desc;
            $faltantes = $faltantes || $sim['faltante'] > 0;
            $lineas[] = [
                'product_id' => (int) $p->id, 'producto' => $p->name, 'cantidad' => $cant, 'stock' => Dinero::q($p->stock),
                'precio' => Dinero::s($precio), 'descuento' => Dinero::s($desc), 'importe' => Dinero::s($importe),
                'costo_peps' => Dinero::s($sim['costo_centimos']), 'ganancia_bruta' => Dinero::s($importe - $sim['costo_centimos']),
                'faltante' => $sim['faltante'],
                'capas' => array_map(fn ($a) => [
                    'lote' => $a['lote_codigo'] ?: 'Sin lote', 'capa' => $a['capa_codigo'], 'cantidad' => $a['cantidad'],
                    'costo_unitario' => Dinero::s($a['costo_unitario_centimos']), 'costo' => Dinero::s($a['costo_centimos']),
                    'ingresado_at' => $a['ingresado_at'],
                ], $sim['asignaciones']),
            ];
        }

        return [
            'lineas' => $lineas,
            'venta_total' => Dinero::s($venta),
            'descuentos' => Dinero::s($descuentos),
            'costo_peps' => Dinero::s($costo),
            'ganancia_bruta' => Dinero::s($venta - $costo),
            'margen_pct' => Dinero::pct($venta - $costo, $venta),
            'hay_faltantes' => $faltantes,
        ];
    }

    private function simularLote(array $d): array
    {
        $lote = $this->lotesQuery()->where('lotes_ingreso.id', (int) ($d['lote_id'] ?? 0))->first();
        if (! $lote || empty($d['product_id'])) {
            return ['message' => 'Elige el lote y el perfume.'];
        }
        $calc = LoteFinanzas::paraLotes(collect([$lote]))[$lote->id];
        $item = collect($calc['items'])->firstWhere('product_id', (int) $d['product_id']);
        $stock = (int) ($item['stock'] ?? 0);
        $m = $calc['metricas'];
        $base = ['stock_anterior' => $stock, 'inversion_actual' => $m['capital_total'], 'ganancia_proyectada_actual' => $m['ganancia_final_proyectada']];

        if ($d['accion'] === 'ingreso') {
            $q = (int) ($d['cantidad'] ?? 0);
            $costo = Dinero::c($d['costo_unitario'] ?? 0);
            $precio = Dinero::c($d['precio_esperado'] ?? ($item['precio_esperado'] ?? DB::table('products')->where('id', $d['product_id'])->value('price')));
            $gasto = Dinero::c($d['gasto_adicional'] ?? 0);

            return $base + [
                'cantidad' => $q,
                'nuevo_stock' => $stock + $q,
                'costo_ingreso' => Dinero::s($q * $costo),
                'nueva_inversion' => Dinero::s(Dinero::c($m['capital_total']) + $q * $costo + $gasto),
                'venta_potencial_adicional' => Dinero::s($q * $precio),
                'ganancia_potencial_adicional' => Dinero::s($q * ($precio - $costo) - $gasto),
            ];
        }
        // Salidas: se reparten por PEPS dentro del lote, igual que la operación real.
        $capas = DB::table('product_lots as pl')->where('pl.lote_ingreso_id', $lote->id)->where('pl.product_id', (int) $d['product_id'])
            ->orderByRaw(MotorPeps::ORDEN)->get(['pl.*']);
        if ($d['accion'] === 'ajuste') {
            $fisica = (int) ($d['cantidad_fisica'] ?? $stock);
            $dif = $fisica - $stock;
            $ultima = $capas->last();
            $unit = $ultima ? Dinero::c($ultima->cost) : 0;
            $costoDif = $dif > 0 ? $dif * $unit : MotorPeps::repartir($capas, abs($dif))['costo_centimos'];

            return $base + [
                'cantidad_fisica' => $fisica,
                'diferencia' => $dif,
                'tipo' => $dif > 0 ? 'Ajuste positivo (sobrante)' : ($dif < 0 ? 'Ajuste negativo (faltante)' : 'Sin diferencia'),
                'costo_asociado' => Dinero::s($costoDif),
                'nuevo_stock' => $fisica,
            ];
        }
        $q = (int) ($d['cantidad'] ?? 0);
        $rep = MotorPeps::repartir($capas, $q);
        $ventaPerdida = 0;
        foreach ($rep['asignaciones'] as $a) {
            $c = $capas->firstWhere('id', $a['capa_id']);
            $ventaPerdida += $a['cantidad'] * Dinero::c($c->precio_esperado ?? 0);
        }

        return $base + [
            'cantidad' => $q,
            'faltante' => $rep['faltante'],
            'costo' => Dinero::s($rep['costo_centimos']),
            'venta_potencial_perdida' => Dinero::s($ventaPerdida),
            // Una merma pierde el costo (ya pagado) y la ganancia que esas unidades iban a dar.
            'impacto_ganancia' => Dinero::s($d['accion'] === 'merma' ? $ventaPerdida : $ventaPerdida - $rep['costo_centimos']),
            'nuevo_stock' => max(0, $stock - $q),
            'capas' => array_map(fn ($a) => ['capa' => $a['capa_codigo'], 'cantidad' => $a['cantidad'], 'costo_unitario' => Dinero::s($a['costo_unitario_centimos'])], $rep['asignaciones']),
        ];
    }

    private function lotePublico(object $l, ?array $calc, bool $detalle): array
    {
        $prov = $l->proveedor_nombre ?? null;
        $base = [
            'id' => (int) $l->id,
            'codigo' => $l->codigo,
            'nombre' => $l->nombre,
            'fecha_ingreso' => (string) $l->fecha_ingreso,
            'provider_id' => $l->provider_id ? (int) $l->provider_id : null,
            'proveedor' => $prov ?: $l->proveedor_texto,
            'proveedor_texto' => $l->proveedor_texto,
            'documento_tipo' => $l->documento_tipo,
            'documento_numero' => $l->documento_numero,
            'estado' => $calc['metricas']['estado'] ?? $l->estado,
            'estado_guardado' => $l->estado,
            'observaciones' => $l->observaciones,
            'responsable' => $l->responsable ?? null,
            'confirmado_at' => $l->confirmado_at,
            'cerrado_at' => $l->cerrado_at,
            'metricas' => $calc['metricas'] ?? null,
            'perfumes' => count($calc['items'] ?? []),
        ];
        if ($detalle) {
            $base['items'] = $calc['items'] ?? [];
            $base['capas'] = $calc['capas'] ?? [];
        }

        return $base;
    }

    /** Rentabilidad por perfume a través de todos los lotes (ranking y baja rotación). */
    private function rankingProductos(array $calc, $lotes): array
    {
        $por = [];
        foreach ($lotes as $l) {
            if ($l->estado === 'pendiente') continue;
            foreach ($calc[$l->id]['items'] ?? [] as $it) {
                $k = $it['product_id'];
                $por[$k] ??= ['product_id' => $k, 'producto' => $it['producto'], 'sku' => $it['sku'], 'vendidas' => 0, 'ingresadas' => 0, 'stock' => 0,
                    'ventas_netas' => 0, 'ganancia' => 0, 'valor_restante' => 0, 'lotes' => 0, 'primer_ingreso' => null];
                $por[$k]['vendidas'] += $it['vendidas'];
                $por[$k]['ingresadas'] += $it['unidades_ingresadas'];
                $por[$k]['stock'] += $it['stock'];
                $por[$k]['ventas_netas'] += Dinero::c($it['ventas_netas']);
                $por[$k]['ganancia'] += Dinero::c($it['ganancia_actual']);
                $por[$k]['valor_restante'] += Dinero::c($it['valor_restante']);
                $por[$k]['lotes']++;
                $f = (string) $l->fecha_ingreso;
                if ($it['stock'] > 0 && ($por[$k]['primer_ingreso'] === null || $f < $por[$k]['primer_ingreso'])) {
                    $por[$k]['primer_ingreso'] = $f;
                }
            }
        }
        $hoy = now()->startOfDay();

        return array_values(array_map(function ($p) use ($hoy) {
            $p['rotacion_pct'] = Dinero::pct($p['vendidas'], $p['ingresadas']);
            $p['margen_pct'] = Dinero::pct($p['ganancia'], $p['ventas_netas']);
            $p['dias_en_stock'] = $p['primer_ingreso'] ? \Carbon\Carbon::parse($p['primer_ingreso'])->diffInDays($hoy) : null;
            $p['agotado'] = $p['stock'] <= 0;
            foreach (['ventas_netas', 'ganancia', 'valor_restante'] as $k) {
                $p[$k] = Dinero::s($p[$k]);
            }

            return $p;
        }, $por));
    }

    private function reglasCabecera(bool $alta): array
    {
        return [
            'nombre' => 'nullable|string|max:160',
            'fecha_ingreso' => ($alta ? 'required' : 'nullable') . '|date|before_or_equal:today',
            'provider_id' => 'nullable|integer',
            'proveedor_texto' => 'nullable|string|max:160',
            'documento_tipo' => 'nullable|string|max:30',
            'documento_numero' => 'nullable|string|max:60',
            'observaciones' => 'nullable|string|max:2000',
        ];
    }

    private function lotesQuery()
    {
        $q = DB::table('lotes_ingreso')->where('lotes_ingreso.company_id', $this->companyId())
            ->leftJoin('users as u', 'u.id', '=', 'lotes_ingreso.user_id')
            ->select('lotes_ingreso.*', 'u.name as responsable');
        if (\Illuminate\Support\Facades\Schema::hasTable('providers')) {
            $q->leftJoin('providers as pv', 'pv.id', '=', 'lotes_ingreso.provider_id')->addSelect('pv.name as proveedor_nombre');
        }

        return $q;
    }

    private function motivoTexto(string $tipo, string $motivo): string
    {
        $grupo = $tipo === 'merma' ? 'merma' : ($tipo === 'devolucion_proveedor' ? 'devolucion_proveedor' : 'correccion');

        return LoteOperaciones::MOTIVOS[$grupo][$motivo] ?? $motivo;
    }

    private function companyId(): int
    {
        $t = app()->bound('tenant') ? app('tenant') : null;

        return (int) ($t->id ?? (request()->user()->company_id ?? 0));
    }

    private function branchId(): ?int
    {
        $id = app()->has('branch_id') ? app('branch_id') : null;

        return $id ? (int) $id : null;
    }

    private function puede(Request $r, string $accion): bool
    {
        $u = $r->user();
        if (! $u) return false;
        if ($accion === 'lotes:ver' && Permisos::puede($u, 'lotes:gestionar')) return true;

        return Permisos::puede($u, $accion);
    }

    private function exigir(Request $r, string $accion)
    {
        if ($this->companyId() <= 0) {
            return response()->json(['message' => 'No se pudo detectar la empresa activa.'], 422);
        }
        if (! $this->puede($r, $accion)) {
            Permisos::registrar($r->user(), $accion, 'rechazada', 'lotes-ingreso');

            return response()->json(['message' => $accion === 'lotes:ver'
                ? 'No tienes permiso para ver los lotes (lotes:ver). Pídelo a tu administrador.'
                : 'No tienes permiso para modificar lotes (lotes:gestionar). Pídelo a tu administrador.'], 403);
        }

        return null;
    }
}
