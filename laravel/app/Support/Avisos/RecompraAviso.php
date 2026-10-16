<?php
namespace App\Support\Avisos;

use App\Support\ProductoVigente;
use App\Support\WhatsApp;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Continuidad de tratamiento — al paciente crónico que está por quedarse sin
 * su medicación.
 *
 * POR QUÉ NO ES PUBLICIDAD, y por qué eso decide cómo está escrito el mensaje:
 * al paciente que toma losartán todos los días, quedarse sin pastillas le
 * sube la presión; el aviso le sirve. Al mismo paciente, un «¡APROVECHA 20%
 * DTO!» le sirve al negocio y a él le estorba — y el que siente que le están
 * vendiendo es el que reporta el número. Por eso el texto no lleva precio, ni
 * descuento, ni urgencia inventada: dice cuándo compró, cada cuánto lo suele
 * comprar y le da una salida explícita («si el médico te lo cambió, no hagas
 * nada»). Un mensaje que admite que puede sobrar es el que no molesta.
 *
 * DE DÓNDE SALE EL RITMO. La microapp «Clientes y Recompra»
 * (CustomersRepurchaseController) ya calcula recompra, pero en dos planos que
 * no sirven aquí: por CLIENTE (cada cuánto vuelve a la botica, sin importar
 * qué lleva) y por PRODUCTO (cada cuánto lo recompra la gente en promedio).
 * Un aviso de continuidad necesita el par CLIENTE×PRODUCTO: a Juan se le acaba
 * SU enalapril, no «el enalapril». Así que se reusa su técnica —LAG() sobre
 * las fechas de compra, mismo filtro de anuladas, mismo factor 0.85 que su
 * campo `sugerencia` («recordatorio a los N×0.85 días»)— pero sobre el par.
 * No se reusa la clase porque va gated por instalación de microapp y una
 * botica sin la app instalada igual necesita este aviso.
 *
 * NADA INVENTADO: no hay posología en la base (ni dosis diaria ni duración de
 * receta), así que NO se estima «te quedan 3 pastillas». Lo único real es su
 * propio historial, y eso es lo que se dice.
 */
class RecompraAviso implements Aviso
{
    /**
     * Tope duro de mensajes por empresa y por corrida.
     *
     * Sin tope, una botica con historia larga podría soltar cientos de
     * mensajes la primera noche que enciende el aviso: eso no es un
     * recordatorio, es una campaña masiva desde un número personal, y es
     * exactamente lo que hace que WhatsApp suspenda la cuenta. 40 es lo que
     * la cola drena con pausas de 15-30 s sin llamar la atención.
     */
    private const TOPE = 40;

    /** Ventana de historial: más atrás el ritmo ya no describe al paciente de hoy. */
    private const MESES_HISTORIAL = 18;

    /** Mínimo de recompras del MISMO producto para hablar de «tratamiento». */
    private const MIN_REPETICIONES = 2; // ⇒ 3 compras o más

    /** Se avisa a partir del 85 % de su intervalo (mismo factor que la microapp). */
    private const FACTOR_AVISO = 0.85;

    /**
     * Y se deja de avisar pasado el 150 % del intervalo: a esa altura ya no es
     * continuidad de tratamiento sino recuperación de un cliente que se fue, y
     * eso sí sería publicidad disfrazada.
     */
    private const FACTOR_CORTE = 1.5;

    /** Salida obligatoria. Sin esto, el primer molesto reporta el número. */
    private const SALIDA = "\n\nSi no deseas recibir estos mensajes, responde BAJA.";

    public static function clave(): string { return 'recompra'; }
    public static function titulo(): string { return 'Recordatorio de continuidad de tratamiento'; }

    public static function descripcion(): string
    {
        return 'Al paciente crónico cuya medicación se le está por acabar, según el ritmo con que la viene comprando. '
            . 'No es promoción: no lleva precios ni ofertas.';
    }

    public static function publico(): string { return 'cliente'; }

    /**
     * APAGADO. Encenderlo solo sería escribirle a pacientes que nunca dijeron
     * que sí; el dueño tiene que ir y prenderlo a conciencia.
     */
    public static function porDefecto(): bool { return false; }

    public static function frecuencia(): string { return 'diario'; }

    public static function mensajes(int $companyId, bool $ejemplo = false): array
    {
        try {
            $co = self::empresa($companyId);
            if (! $co) return [];
            $marca = self::marca($co);

            $filas = self::candidatos($companyId);

            $out = [];
            $yaAvisados = [];   // un mensaje por persona: dos seguidos ya son spam

            foreach ($filas as $f) {
                if (count($out) >= self::TOPE) break;

                $cid = (int) $f->cid;
                if (isset($yaAvisados[$cid])) continue;

                // La baja manda sobre cualquier criterio comercial.
                if (! Cola::clientePermiteWhatsApp($cid)) continue;

                // El teléfono viene como lo tecleó el cajero: con guiones, con
                // espacios, a veces un fijo o un número incompleto. Un número
                // mal formado NO da error al enviar —Evolution responde 200 y
                // el mensaje no llega—, así que descartarlo aquí es la única
                // forma de que el fallo no sea invisible.
                $numero = WhatsApp::normalizar($f->phone ?? null);
                if (! $numero) continue;

                $dias = (int) round((float) $f->dias_prom);
                if ($dias < 1) continue;

                $texto = self::texto(
                    self::nombrePila($f->customer_name ?? ''),
                    $marca,
                    (string) ($f->producto ?? ''),
                    (string) $f->ultima,
                    $dias
                );

                $yaAvisados[$cid] = true;
                $out[] = [
                    'numero' => $numero,
                    'texto'  => $texto,
                    // La huella dura lo que su propio ciclo: al que compra cada
                    // 30 días se le puede volver a escribir al mes siguiente,
                    // al que compra cada 90 no. Una ventana fija repetiría el
                    // aviso a unos y lo silenciaría para siempre a otros.
                    'dedupe'       => 'recompra:c' . $cid . ':p' . (int) $f->pid,
                    'dedupe_horas' => max(72, min(24 * 120, $dias * 24)),
                ];
            }

            if (! $ejemplo) return $out;

            // ── Modo ejemplo ────────────────────────────────────────────────
            // El contenido es real; el DESTINATARIO es el dueño. Probar no
            // puede significar escribirle a un paciente de verdad.
            $destino = WhatsApp::destino($companyId);
            if (! $destino) return [];

            if (! $out) {
                // Sin candidatos no se fabrica un paciente de mentira: eso
                // probaría el canal y mentiría sobre los datos. Se dice.
                return [[
                    'numero' => $destino,
                    'texto'  => "Prueba de {$marca}: hoy ningún paciente cumple el criterio de continuidad "
                        . "(al menos 3 compras del mismo producto y su ritmo por cumplirse), así que este aviso "
                        . "no habría enviado nada. El canal de WhatsApp sí está funcionando: este mensaje llegó.",
                ]];
            }

            return [['numero' => $destino, 'texto' => $out[0]['texto']]];
        } catch (\Throwable $e) {
            // Nunca lanza: quien llama recorre avisos y empresas.
            return [];
        }
    }

    /**
     * Pares cliente×producto cuyo ritmo propio está por cumplirse.
     *
     * Se trae más de la cuenta (TOPE × 4) porque después se descartan bajas y
     * teléfonos inválidos, y sin margen el tope real quedaría muy por debajo.
     */
    private static function candidatos(int $companyId): array
    {
        foreach (['sales', 'sale_items', 'customers', 'products'] as $t) {
            if (! Schema::hasTable($t)) return [];
        }
        foreach ([['sales', 'customer_id'], ['sales', 'company_id'], ['customers', 'phone'],
                  ['customers', 'company_id'], ['products', 'company_id']] as [$t, $c]) {
            if (! Schema::hasColumn($t, $c)) return [];
        }

        $desde = now()->subMonthsNoOverflow(self::MESES_HISTORIAL)->startOfDay();
        $limite = self::TOPE * 4;

        // sale_items.company_id existe pero llegó tarde y hay filas viejas en
        // NULL; se cae a la de la venta, que sí está siempre. DB::table() no
        // aplica el scope de Eloquent: cada tabla lleva su company_id a mano.
        $sql = "
            WITH compras AS (
                SELECT s.customer_id AS cid, si.product_id AS pid, s.created_at::date AS d
                FROM sale_items si
                JOIN sales s ON s.id = si.sale_id
                WHERE s.company_id = ?
                  AND COALESCE(si.company_id, s.company_id) = ?
                  AND s.customer_id IS NOT NULL
                  AND si.product_id IS NOT NULL
                  AND s.created_at >= ?
                  AND " . self::noAnulada('s') . "
                GROUP BY s.customer_id, si.product_id, s.created_at::date
            ),
            huecos AS (
                SELECT cid, pid, d,
                       (d - LAG(d) OVER (PARTITION BY cid, pid ORDER BY d))::int AS gap
                FROM compras
            ),
            ritmo AS (
                SELECT cid, pid,
                       COUNT(*)  FILTER (WHERE gap BETWEEN 5 AND 200) AS repeticiones,
                       AVG(gap)  FILTER (WHERE gap BETWEEN 5 AND 200) AS dias_prom,
                       MAX(d) AS ultima
                FROM huecos
                GROUP BY cid, pid
            )
            SELECT r.cid, r.pid, r.repeticiones, r.dias_prom, r.ultima,
                   c.customer_name, c.phone,
                   p.name AS producto
            FROM ritmo r
            JOIN customers c ON c.id = r.cid AND c.company_id = ?
            JOIN products  p ON p.id = r.pid AND p.company_id = ?
            WHERE r.repeticiones >= ?
              AND r.dias_prom IS NOT NULL
              AND COALESCE(NULLIF(TRIM(c.phone), ''), '') <> ''
              AND COALESCE(p.stock, 0) > 0
              AND " . self::noServicio('p') . "
              AND " . self::esMedicamento('p') . "
              AND (CURRENT_DATE - r.ultima)::int >= FLOOR(r.dias_prom * " . self::FACTOR_AVISO . ")
              AND (CURRENT_DATE - r.ultima)::int <= FLOOR(r.dias_prom * " . self::FACTOR_CORTE . ")
            ORDER BY r.repeticiones DESC, r.dias_prom ASC
            LIMIT {$limite}
        ";

        try {
            return DB::select($sql, [$companyId, $companyId, $desde, $companyId, $companyId, self::MIN_REPETICIONES]);
        } catch (\Throwable $e) {
            return [];
        }
    }

    /**
     * El texto. Corto, tuteando, con nombre y botica, y sin una sola palabra
     * de venta: lo que lo vuelve legítimo es que informe, no que ofrezca.
     */
    private static function texto(string $nombre, string $marca, string $producto, string $ultima, int $dias): string
    {
        $fecha = date('d/m/Y', strtotime($ultima));
        $hola = $nombre !== '' ? "Hola {$nombre}" : 'Hola';

        return "{$hola}, te escribimos de {$marca}.\n\n"
            . "Tu última compra de {$producto} fue el {$fecha}. Por el ritmo con el que lo vienes llevando "
            . "(cada {$dias} días aprox.), estos días se te estaría terminando.\n\n"
            . "Si sigues en tratamiento, avísanos y te lo dejamos separado. Si el médico te lo cambió o ya lo "
            . "conseguiste en otro lado, no hace falta que hagas nada."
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

    /** Solo el primer nombre: «Hola José Antonio Quispe Mamani» suena a cobranza. */
    private static function nombrePila(string $nombre): string
    {
        $n = trim(preg_replace('/\s+/', ' ', $nombre));
        if ($n === '') return '';
        $primera = explode(' ', $n)[0];
        return mb_convert_case(mb_strtolower($primera, 'UTF-8'), MB_CASE_TITLE, 'UTF-8');
    }

    /** Mismos estados anulados que usan las microapps: si divergieran, no cuadraría. */
    private static function noAnulada(string $alias): string
    {
        $col = $alias . '.status';
        return "COALESCE(lower({$col}),'') NOT IN ('cancelado','cancelada','anulado','anulada','void','cancelled')";
    }

    /**
     * Solo lo que es medicamento de verdad.
     *
     * El texto habla de TRATAMIENTO, y esa palabra es la que lo separa de la
     * publicidad. Aplicada a un desodorante que alguien compra cada mes, deja
     * de ser información sanitaria y pasa a ser exactamente lo que este aviso
     * no quiere ser. Se reconoce por los datos que ya trae el producto —código
     * DIGEMID, principio activo, ATC o venta bajo receta—; si ninguno está, no
     * se supone que lo sea.
     */
    private static function esMedicamento(string $alias): string
    {
        $a = $alias . '.';
        $ors = [];
        foreach (['digemid_code', 'chemical_compound', 'generic_name', 'atc_code'] as $col) {
            if (Schema::hasColumn('products', $col)) {
                $ors[] = "COALESCE(NULLIF(TRIM({$a}{$col}), ''), '') <> ''";
            }
        }
        if (Schema::hasColumn('products', 'principio_activo_id')) {
            $ors[] = "{$a}principio_activo_id IS NOT NULL";
        }
        if (Schema::hasColumn('products', 'prescription_required')) {
            $ors[] = "COALESCE({$a}prescription_required, false) = true";
        }
        // Sin ninguna de esas columnas no hay forma de distinguir: se deja pasar
        // en vez de dejar el aviso mudo para siempre en esa instancia.
        return $ors ? '(' . implode(' OR ', $ors) . ')' : '(true)';
    }

    /**
     * Servicios y placeholders fuera: «RETIRO DE YAPE» se registra con stock
     * ficticio enorme y sería el producto más «recomprado» de la botica.
     */
    private static function noServicio(string $alias): string
    {
        $a = $alias . '.';
        $sql = "COALESCE({$a}stock,0) < 100000"
            . " AND upper({$a}name) NOT LIKE 'SERVICIO%'"
            . " AND upper({$a}name) NOT LIKE '%RETIRO DE YAPE%'"
            . " AND upper({$a}name) NOT LIKE 'DELIVERY%'"
            . " AND upper({$a}name) NOT LIKE 'COPIA %'"
            . " AND upper({$a}name) NOT LIKE 'IMPRESION%'";
        if (Schema::hasColumn('products', 'is_service')) {
            $sql .= " AND COALESCE({$a}is_service, false) = false";
        }
        // Producto dado de baja/fusionado: no se recuerda un tratamiento con él.
        $sql .= ' AND ' . ProductoVigente::sql($alias);
        return '(' . $sql . ')';
    }
}
