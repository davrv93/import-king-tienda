<?php
namespace App\Support\Avisos;

use App\Support\WhatsApp;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Retiro sanitario de DIGEMID que toca MI inventario.
 *
 * NO existe una tabla `digemid_retiros`: los retiros del mercado viven en
 * digemid_alerts con source = 'DIGEMID-RETIRO', igual que las alertas, para
 * reutilizar el bloqueo de lote del POS (ver DigemidAlertController). El nombre
 * `digemid_retiros` que se ve por el sistema es la clave de permiso y el nombre
 * de la vista del frontend, no una tabla.
 *
 * Esas filas son NACIONALES: se ingestan una vez y su company_id queda en NULL
 * porque el retiro no es de nadie en particular. Lo que sí es de la botica es el
 * stock, así que el filtro por empresa va del lado de product_lots/products —
 * exactamente donde lo pone el controlador.
 *
 * REGLA DEL AVISO: solo se avisa de retiros cuyos lotes están en el inventario
 * de la botica Y con stock. DIGEMID publica decenas de retiros al mes de
 * productos que esta botica no vende; avisarlos todos convierte el canal en
 * ruido y en dos semanas nadie lee los mensajes. Un lote agotado tampoco se
 * avisa: ya no se puede vender, y el riesgo real es vender.
 */
class RetiroDigemidAviso implements Aviso
{
    /** Cuántos retiros se detallan en el mensaje: el resto va en una línea final. */
    private const MAX_LINEAS = 5;

    public static function clave(): string { return 'retiro_digemid'; }

    public static function titulo(): string { return 'Retiro sanitario DIGEMID'; }

    public static function descripcion(): string
    {
        return 'Revisa los retiros del mercado de DIGEMID y te avisa, en un solo mensaje, de los que afectan lotes que tienes en stock, con la cantidad en riesgo. Dos cortes al día: 1:00 p. m. y 6:00 p. m.';
    }

    public static function publico(): string { return 'dueno'; }

    public static function porDefecto(): bool { return true; }

    public static function frecuencia(): string { return 'cortes'; }

    public static function mensajes(int $companyId, bool $ejemplo = false): array
    {
        try {
            $destino = WhatsApp::destino($companyId);
            if (! $destino) return [];

            if (! Schema::hasTable('digemid_alerts') || ! Schema::hasTable('product_lots') || ! Schema::hasTable('products')) {
                return $ejemplo ? [self::sinDatos($destino, 'Este sistema no tiene cargado el módulo de retiros de DIGEMID.')] : [];
            }

            $afectados = self::retirosConStock($companyId);

            if ($ejemplo) {
                if (! $afectados) {
                    return [self::sinDatos(
                        $destino,
                        'Hoy no hay ningún retiro sanitario de DIGEMID que toque tu inventario: ningún lote retirado coincide con lo que tienes en stock. Ese es el resultado bueno, y es el que verás la mayoría de los días.'
                    )];
                }
                $m = self::mensaje($destino, $afectados);
                $m['texto'] = '[PRUEBA] ' . $m['texto'];
                $m['dedupe'] = null;          // el botón «Probar» debe funcionar siempre
                $m['dedupe_horas'] = 0;
                return [$m];
            }

            if (! $afectados) return [];

            return [self::mensaje($destino, $afectados)];
        } catch (\Throwable $e) {
            return [];
        }
    }

    /**
     * Retiros vigentes cruzados contra el inventario de ESTA botica.
     *
     * El cruce se hace por lote en UNA sola consulta agrupada, no un SELECT por
     * retiro: la tabla de alertas crece sola con cada ingesta y un N+1 aquí
     * castigaría a todas las empresas del comando, no solo a esta.
     */
    private static function retirosConStock(int $companyId): array
    {
        $q = DB::table('digemid_alerts')->where('source', 'DIGEMID-RETIRO');

        // Las filas nacionales van sin empresa; si alguna instancia las guardó
        // con company_id, se respeta el aislamiento y solo se ven las suyas.
        if (Schema::hasColumn('digemid_alerts', 'company_id')) {
            $q->where(function ($w) use ($companyId) {
                $w->whereNull('company_id')->orWhere('company_id', $companyId);
            });
        }
        if (Schema::hasColumn('digemid_alerts', 'status')) {
            $q->where('status', 'activa');
        }
        if (Schema::hasColumn('digemid_alerts', 'published_at')) {
            $q->orderByDesc('published_at');
        }

        $retiros = $q->orderByDesc('id')->limit(300)->get();
        if ($retiros->isEmpty()) return [];

        $todos = [];
        foreach ($retiros as $r) {
            foreach (self::lotes($r->lot ?? '') as $l) $todos[] = $l;
        }
        $stock = self::stockPorLote($companyId, $todos);
        if (! $stock) return [];

        $out = [];
        $vistos = [];
        foreach ($retiros as $r) {
            // Una misma ingesta repite el retiro una vez por lote; se agrupa por
            // su clave natural para no mandar cinco WhatsApp del mismo caso.
            $clave = trim((string) ($r->action ?: $r->code ?: $r->title));
            if ($clave !== '' && isset($vistos[$clave])) continue;

            $unidades = 0.0;
            $lotesTocados = [];
            $productos = [];
            foreach (self::lotes($r->lot ?? '') as $l) {
                foreach ($stock[strtoupper($l)] ?? [] as $mio) {
                    if ($mio['unidades'] <= 0) continue;

                    // EL LOTE NO BASTA. Los números de lote no son únicos entre
                    // laboratorios, así que el mismo «2090054» puede ser el de
                    // un retiro de MULTIXIDINA y, en mi anaquel, el de una
                    // CLINDAMICINA que está perfectamente bien.
                    //
                    // Pasó de verdad: el 2026-08-27 los TRES retiros que este
                    // aviso dio por afectados eran falsos —LIDENART casaba con
                    // un ketorolaco, MULTIXIDINA y DECORTEN con una
                    // clindamicina—, y el mensaje mandó a retirar del anaquel
                    // productos sanos. Un aviso sanitario que se equivoca tres
                    // de tres deja de leerse, y entonces tampoco sirve el día
                    // que acierta.
                    if (! self::coincideProducto($r, $mio)) continue;

                    $unidades += $mio['unidades'];
                    $productos[$mio['nombre']] = true;
                    $lotesTocados[$l] = true;
                }
            }
            $lotesTocados = array_keys($lotesTocados);
            if (! $lotesTocados) continue;

            if ($clave !== '') $vistos[$clave] = true;
            $out[] = [
                'id'       => (int) $r->id,
                'code'     => trim((string) ($r->code ?? '')),
                'producto' => trim((string) ($r->product ?: $r->title ?? '')),
                'motivo'   => trim((string) ($r->type ?? '')),
                'lotes'    => $lotesTocados,
                'unidades' => $unidades,
                // El nombre con el que ESTÁ en mi catálogo, que puede no ser el
                // de DIGEMID: es el que hay que buscar en el anaquel.
                'mios'     => array_keys($productos),
            ];
        }
        return $out;
    }

    /**
     * Unidades en stock por lote, acotadas a la empresa por products.company_id.
     *
     * El filtro va sobre products y no sobre product_lots porque el producto es
     * el dueño real del lote; ambas tablas tienen company_id, pero cruzarlas por
     * la que se une con el retiro deja menos margen a que una fila legada sin
     * company_id se cuele a otra botica.
     */
    private static function stockPorLote(int $companyId, array $lotes): array
    {
        $lotes = array_values(array_unique(array_map('strtoupper', array_filter($lotes))));
        if (! $lotes) return [];
        // Tope: un retiro puede traer cientos de lotes y el IN no puede crecer
        // sin límite.
        $lotes = array_slice($lotes, 0, 2000);

        $lotCol = Schema::hasColumn('product_lots', 'lot') ? 'lot'
                : (Schema::hasColumn('product_lots', 'lot_number') ? 'lot_number' : null);
        if (! $lotCol) return [];

        $qtyCol = Schema::hasColumn('product_lots', 'qty_available') ? 'qty_available'
                : (Schema::hasColumn('product_lots', 'stock') ? 'stock'
                : (Schema::hasColumn('product_lots', 'qty') ? 'qty' : null));

        $ph = implode(',', array_fill(0, count($lotes), '?'));
        $suma = $qtyCol ? "SUM(COALESCE(pl.$qtyCol, 0))" : 'COUNT(*)';

        // Se agrupa por lote Y POR PRODUCTO, no solo por lote. Agrupar solo por
        // lote fundía en una cifra el stock de productos distintos que casaban
        // por número: en Botica Lima las «20 unidades» del lote 2090054
        // aparecían a la vez en dos retiros de dos medicamentos distintos, y
        // eran las mismas 20 unidades de un tercero.
        $rsCol = Schema::hasColumn('products', 'sanitary_registry') ? 'p.sanitary_registry'
               : (Schema::hasColumn('products', 'rs') ? 'p.rs' : "''");

        $q = DB::table('product_lots as pl')
            ->join('products as p', 'p.id', '=', 'pl.product_id')
            ->whereRaw("UPPER(TRIM(pl.$lotCol)) IN ($ph)", $lotes)
            ->groupByRaw("UPPER(TRIM(pl.$lotCol)), p.id, p.name, {$rsCol}")
            ->selectRaw("UPPER(TRIM(pl.$lotCol)) as k, p.name as nombre, {$rsCol} as rs, {$suma} as unidades");

        // DB::table no aplica el scope de Eloquent: el company_id va a mano.
        if (Schema::hasColumn('products', 'company_id')) {
            $q->where('p.company_id', $companyId);
        } else {
            return []; // sin columna de empresa no hay forma de aislar: mejor nada
        }

        $map = [];
        foreach ($q->get() as $r) {
            $map[$r->k][] = [
                'nombre'   => (string) $r->nombre,
                'rs'       => (string) ($r->rs ?? ''),
                'unidades' => (float) $r->unidades,
            ];
        }
        return $map;
    }

    /**
     * Delega en el criterio compartido: el aviso de WhatsApp y el bloqueo del
     * POS tienen que decidir lo mismo. Ver App\Support\DigemidMatch.
     */
    private static function coincideProducto(object $retiro, array $mio): bool
    {
        return \App\Support\DigemidMatch::coincide($retiro, (string) $mio['nombre'], $mio['rs'] ?? null);
    }

    /** La columna `lot` trae varios lotes separados por coma (mismo criterio que DigemidAlertController). */
    private static function lotes(?string $lot): array
    {
        return array_values(array_filter(
            array_map('trim', explode(',', (string) $lot)),
            fn ($l) => $l !== '' && strtoupper($l) !== 'SIN DATO'
        ));
    }

    /**
     * UN mensaje con todos los retiros que tocan el stock, nunca uno por retiro.
     *
     * Antes salía un WhatsApp por cada uno. Con el ritmo normal de DIGEMID
     * —entre 5 y 13 retiros publicados al mes— eso casi nunca se notaba, pero
     * la PRIMERA carga de una instancia ingesta el histórico entero de golpe:
     * el 2026-08-25 entraron 145 retiros en cuatro minutos, 59 de ellos en el
     * mismo minuto. Los que tocaran stock habrían salido como una ráfaga de
     * mensajes consecutivos, que es justo el patrón por el que WhatsApp
     * restringe un número.
     *
     * La huella cubre EL CONJUNTO y no cada retiro por separado, así que los
     * dos cortes del día no repiten lo mismo y, en cuanto aparece uno nuevo,
     * el mensaje vuelve a salir con la lista completa —que es lo correcto:
     * todos siguen en el anaquel hasta que se retiren.
     */
    private static function mensaje(string $destino, array $afectados): array
    {
        $total = count($afectados);
        $muestra = array_slice($afectados, 0, self::MAX_LINEAS);

        $l = [];
        $l[] = $total === 1
            ? '🚨 *Retiro sanitario DIGEMID* — tienes este producto en stock'
            : '🚨 *Retiro sanitario DIGEMID* — tienes ' . $total . ' de estos productos en stock';
        $l[] = '';

        foreach ($muestra as $i => $a) {
            $enc = $a['producto'] !== '' ? mb_substr($a['producto'], 0, 90) : ($a['code'] ?: 'Producto sin nombre');
            $l[] = ($total === 1 ? '' : ($i + 1) . '. ') . '*' . $enc . '*';

            $det = [];
            if ($a['code'] !== '')   $det[] = mb_substr($a['code'], 0, 40);
            if ($a['motivo'] !== '') $det[] = mb_substr($a['motivo'], 0, 60);
            if ($det) $l[] = '   ' . implode(' · ', $det);

            // DIGEMID lo llama de una forma y el catálogo puede llamarlo de
            // otra. Quien va al anaquel busca por el nombre de SU sistema.
            $mios = array_filter($a['mios'] ?? [], fn ($n) => mb_stripos($enc, $n) === false && mb_stripos($n, $enc) === false);
            if ($mios) {
                $ver = array_slice($mios, 0, 2);
                $l[] = '   En tu catálogo: ' . implode(' / ', array_map(fn ($n) => mb_substr($n, 0, 60), $ver))
                    . (count($mios) > count($ver) ? ' +' . (count($mios) - count($ver)) : '');
            }

            $lotes = array_slice($a['lotes'], 0, 4);
            $l[] = '   Lote' . (count($a['lotes']) === 1 ? '' : 's') . ': ' . implode(', ', $lotes)
                . (count($a['lotes']) > count($lotes) ? ' +' . (count($a['lotes']) - count($lotes)) : '')
                . ' — ' . self::unidades($a['unidades']) . ' en inventario';
        }

        if ($total > self::MAX_LINEAS) {
            $l[] = '';
            $l[] = '…y ' . ($total - self::MAX_LINEAS) . ' más. La lista completa está en Retiros del mercado.';
        }

        $l[] = '';
        $l[] = $total === 1 ? '👉 Sácalo de la venta y sepáralo hoy.' : '👉 Sácalos de la venta y sepáralos hoy.';

        // La huella se arma con los retiros listados: mismo conjunto, mismo
        // mensaje, y no se repite. Uno nuevo cambia la clave y vuelve a salir.
        $ids = array_map(fn ($a) => $a['id'], $afectados);
        sort($ids);

        return [
            'numero' => $destino,
            'texto'  => implode("\n", $l),
            'dedupe' => 'retiro_digemid:' . md5(implode(',', $ids)),
            // Un mes: el retiro sigue vigente mientras quede stock y repetirlo
            // en cada corte haría que se ignorara justo el que importa.
            'dedupe_horas' => 24 * 30,
        ];
    }

    /** «3 unidades» / «2.5 unidades», sin decimales de relleno. */
    private static function unidades(float $n): string
    {
        $txt = rtrim(rtrim(number_format($n, 2, '.', ''), '0'), '.');
        return $txt . ' unidad' . ((float) $txt === 1.0 ? '' : 'es');
    }

    private static function sinDatos(string $destino, string $texto): array
    {
        return ['numero' => $destino, 'texto' => 'Prueba de aviso — Retiros DIGEMID. ' . $texto, 'dedupe' => null, 'dedupe_horas' => 0];
    }
}
