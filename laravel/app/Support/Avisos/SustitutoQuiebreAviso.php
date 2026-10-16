<?php
namespace App\Support\Avisos;

use App\Http\Controllers\Api\PosEquivalentesController;
use App\Support\ProductoVigente;
use App\Support\WhatsApp;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Sustituto disponible — al cliente que se llevaba algo que ahora está en
 * quiebre, cuando la botica SÍ tiene el equivalente.
 *
 * QUÉ CUENTA COMO «LO PIDIÓ Y NO HABÍA». El sistema no guarda las veces que
 * alguien preguntó por un producto y se fue con las manos vacías: no existe
 * tabla de demanda insatisfecha, y fabricarla desde el aire sería inventar. El
 * único rastro REAL de que a una persona le hace falta ese producto es que ya
 * lo compró aquí. Así que el disparador es: cliente identificado que se llevó
 * X hace poco + X hoy sin stock + equivalente en stock. Eso no adivina la
 * intención, la deduce de una compra que ocurrió.
 *
 * DE DÓNDE SALE EL EQUIVALENTE. Del mismo motor que usa el POS
 * (PosEquivalentesController → EquivalenciasController): mismo principio
 * activo por catálogo DIGEMID + misma concentración + misma forma
 * farmacéutica, sobre el inventario propio y con stock > 0. NO se reimplementa
 * el criterio aquí: dos definiciones de «equivalente» acabarían divergiendo, y
 * el día que diverjan este aviso le estaría recomendando a un paciente algo
 * que el mostrador no considera equivalente. Si el motor no puede resolver el
 * principio activo, no hay mensaje — jamás se adivina una equivalencia.
 *
 * El motor se lee a través de PosEquivalentesController y no del controlador
 * base porque aquel anula el gate de instalación de microapp: una botica que
 * no tiene «Equivalencias y Ahorro» instalada igual necesita este aviso.
 */
class SustitutoQuiebreAviso implements Aviso
{
    /**
     * Tope duro por empresa y corrida. Un quiebre de un producto muy rotado
     * puede alcanzar a decenas de clientes a la vez; 25 mensajes es un aviso,
     * 250 es una campaña masiva desde el número de la botica.
     */
    private const TOPE = 25;

    /**
     * Cuán reciente tiene que ser la compra. Más de un mes atrás ya no es
     * «se quedó sin lo suyo», es una recomendación no pedida.
     */
    private const DIAS_RECIENTE = 30;

    /** Salida obligatoria: es lo que evita el reporte. */
    private const SALIDA = "\n\nSi no deseas recibir estos mensajes, responde BAJA.";

    public static function clave(): string { return 'sustituto_quiebre'; }
    public static function titulo(): string { return 'Sustituto disponible en un quiebre'; }

    public static function descripcion(): string
    {
        return 'Al cliente que compraba un producto que ahora está sin stock, cuando hay un equivalente '
            . '(mismo principio activo, concentración y forma) disponible.';
    }

    public static function publico(): string { return 'cliente'; }

    /** APAGADO: escribe a terceros que nunca autorizaron nada. */
    public static function porDefecto(): bool { return false; }

    public static function frecuencia(): string { return 'evento'; }

    public static function mensajes(int $companyId, bool $ejemplo = false): array
    {
        try {
            $co = self::empresa($companyId);
            if (! $co) return [];
            $marca = self::marca($co);

            $filas = self::candidatos($companyId);

            $out = [];
            $yaAvisados = [];   // uno por persona
            $cache = [];        // equivalentes por producto: el motor es caro

            // El motor de equivalencias resuelve la empresa por app('tenant'),
            // porque nació sirviendo peticiones HTTP. Aquí no hay petición, así
            // que se ata el tenant a mano y se restaura al salir: dejarlo atado
            // envenenaría los avisos de la siguiente empresa del bucle.
            $previo = app()->bound('tenant') ? app('tenant') : null;
            app()->instance('tenant', $co);

            try {
                foreach ($filas as $f) {
                    if (count($out) >= self::TOPE) break;

                    $cid = (int) $f->cid;
                    $pid = (int) $f->pid;
                    if (isset($yaAvisados[$cid])) continue;

                    // La baja manda sobre cualquier criterio comercial.
                    if (! Cola::clientePermiteWhatsApp($cid)) continue;

                    $numero = WhatsApp::normalizar($f->phone ?? null);
                    if (! $numero) continue;   // fijo, incompleto o mal tecleado

                    if (! array_key_exists($pid, $cache)) {
                        $cache[$pid] = self::equivalente($pid);
                    }
                    $alt = $cache[$pid];
                    if (! $alt) continue;      // sin equivalente resuelto, no hay nada honesto que decir

                    $yaAvisados[$cid] = true;
                    $out[] = [
                        'numero' => $numero,
                        'texto'  => self::texto(
                            self::nombrePila($f->customer_name ?? ''),
                            $marca,
                            (string) ($f->producto ?? ''),
                            $alt
                        ),
                        // Un quiebre puede durar semanas: sin ventana larga el
                        // mismo cliente recibiría el mismo aviso cada día que
                        // el producto siga faltando.
                        'dedupe'       => 'sustituto:c' . $cid . ':p' . $pid,
                        'dedupe_horas' => 24 * 30,
                    ];
                }
            } finally {
                if ($previo) app()->instance('tenant', $previo);
                else app()->forgetInstance('tenant');
            }

            if (! $ejemplo) return $out;

            // ── Modo ejemplo: contenido real, destinatario el dueño ─────────
            $destino = WhatsApp::destino($companyId);
            if (! $destino) return [];

            if (! $out) {
                return [[
                    'numero' => $destino,
                    'texto'  => "Prueba de {$marca}: ahora mismo no hay ningún cliente reciente cuyo producto "
                        . "esté en quiebre CON un equivalente en stock, así que este aviso no habría enviado nada. "
                        . "El canal de WhatsApp sí funciona: este mensaje llegó.",
                ]];
            }

            return [['numero' => $destino, 'texto' => $out[0]['texto']]];
        } catch (\Throwable $e) {
            return [];
        }
    }

    /**
     * Mejor equivalente EN STOCK para un producto en quiebre, según el motor
     * del POS. Devuelve null si el motor no pudo resolver el principio activo
     * o si no hay nada disponible: mejor vacío que una recomendación inventada.
     */
    private static function equivalente(int $productId): ?array
    {
        try {
            $resp = (new PosEquivalentesController())->pointer(new Request(), $productId);
            if ($resp->getStatusCode() !== 200) return null;
            $d = $resp->getData(true);
            if (empty($d['resoluble'])) return null;

            // «alternativas» ya viene filtrada a stock > 0 y ordenada por precio
            // ascendente por el propio motor; el primero es el que corresponde.
            $alt = $d['alternativas'][0] ?? null;
            if (! is_array($alt) || trim((string) ($alt['name'] ?? '')) === '') return null;

            return [
                'nombre'   => (string) $alt['name'],
                'precio'   => (float) ($alt['price'] ?? 0),
                'criterio' => trim((string) ($d['criterio'] ?? '')),
            ];
        } catch (\Throwable $e) {
            return null;
        }
    }

    /** Pares cliente×producto en quiebre, del más reciente al más viejo. */
    private static function candidatos(int $companyId): array
    {
        foreach (['sales', 'sale_items', 'customers', 'products'] as $t) {
            if (! Schema::hasTable($t)) return [];
        }
        foreach ([['sales', 'customer_id'], ['sales', 'company_id'], ['customers', 'phone'],
                  ['customers', 'company_id'], ['products', 'company_id'], ['products', 'stock']] as [$t, $c]) {
            if (! Schema::hasColumn($t, $c)) return [];
        }

        $desde = now()->subDays(self::DIAS_RECIENTE)->startOfDay();
        $limite = self::TOPE * 4;   // margen para las bajas y los teléfonos inválidos

        // DB::table() no aplica el scope de Eloquent: customers, products y
        // sales llevan su company_id explícito. sale_items lo tiene nullable en
        // filas antiguas y se cae al de la venta.
        $sql = "
            WITH pedidos AS (
                SELECT s.customer_id AS cid, si.product_id AS pid, MAX(s.created_at::date) AS ultima
                FROM sale_items si
                JOIN sales s ON s.id = si.sale_id
                WHERE s.company_id = ?
                  AND COALESCE(si.company_id, s.company_id) = ?
                  AND s.customer_id IS NOT NULL
                  AND si.product_id IS NOT NULL
                  AND s.created_at >= ?
                  AND " . self::noAnulada('s') . "
                GROUP BY s.customer_id, si.product_id
            )
            SELECT q.cid, q.pid, q.ultima, c.customer_name, c.phone, p.name AS producto
            FROM pedidos q
            JOIN customers c ON c.id = q.cid AND c.company_id = ?
            JOIN products  p ON p.id = q.pid AND p.company_id = ?
            WHERE COALESCE(p.stock, 0) <= 0
              AND COALESCE(NULLIF(TRIM(c.phone), ''), '') <> ''
              AND " . self::noServicio('p') . "
            ORDER BY q.ultima DESC
            LIMIT {$limite}
        ";

        try {
            return DB::select($sql, [$companyId, $companyId, $desde, $companyId, $companyId]);
        } catch (\Throwable $e) {
            return [];
        }
    }

    /**
     * El texto dice qué falta y qué hay, con el criterio de equivalencia a la
     * vista: al paciente le importa que sea el MISMO principio activo, no que
     * sea «una alternativa». Sin esa frase el mensaje parece un cambiazo.
     */
    private static function texto(string $nombre, string $marca, string $producto, array $alt): string
    {
        $hola = $nombre !== '' ? "Hola {$nombre}" : 'Hola';
        $precio = $alt['precio'] > 0 ? ' (S/ ' . number_format($alt['precio'], 2) . ')' : '';
        $criterio = $alt['criterio'] !== '' ? " — {$alt['criterio']}" : '';

        return "{$hola}, te escribimos de {$marca}.\n\n"
            . "El {$producto} que llevaste se nos agotó. Sí tenemos {$alt['nombre']}{$precio}, "
            . "con el mismo principio activo, concentración y forma farmacéutica{$criterio}.\n\n"
            . "Si te sirve, avísanos y te lo separamos. Ante cualquier duda, consulta con tu médico o "
            . "con nuestro químico farmacéutico."
            . self::SALIDA;
    }

    /* ── utilidades ──────────────────────────────────────────────────────── */

    private static function empresa(int $companyId)
    {
        if (! Schema::hasTable('companies')) return null;
        return DB::table('companies')->where('id', $companyId)->first();
    }

    private static function marca($co): string
    {
        $m = trim((string) ($co->nombre_comercial ?? '')) ?: trim((string) ($co->razon_social ?? ''));
        return $m !== '' ? $m : 'tu botica';
    }

    private static function nombrePila(string $nombre): string
    {
        $n = trim(preg_replace('/\s+/', ' ', $nombre));
        if ($n === '') return '';
        return mb_convert_case(mb_strtolower(explode(' ', $n)[0], 'UTF-8'), MB_CASE_TITLE, 'UTF-8');
    }

    private static function noAnulada(string $alias): string
    {
        $col = $alias . '.status';
        return "COALESCE(lower({$col}),'') NOT IN ('cancelado','cancelada','anulado','anulada','void','cancelled')";
    }

    private static function noServicio(string $alias): string
    {
        $a = $alias . '.';
        $sql = "upper({$a}name) NOT LIKE 'SERVICIO%'"
            . " AND upper({$a}name) NOT LIKE '%RETIRO DE YAPE%'"
            . " AND upper({$a}name) NOT LIKE 'DELIVERY%'"
            . " AND upper({$a}name) NOT LIKE 'COPIA %'"
            . " AND upper({$a}name) NOT LIKE 'IMPRESION%'";
        if (Schema::hasColumn('products', 'is_service')) {
            $sql .= " AND COALESCE({$a}is_service, false) = false";
        }
        // Producto dado de baja/fusionado: no se le avisa un sustituto a nadie.
        $sql .= ' AND ' . ProductoVigente::sql($alias);
        return '(' . $sql . ')';
    }
}
