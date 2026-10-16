<?php
namespace App\Support\Avisos;

use App\Support\WhatsApp;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Schema;

/**
 * Mantenimiento anual: el proyecto entregado cumple 11 meses.
 *
 * POR QUÉ 11 Y NO 12. A los 12 meses ya no hay nada que vender: la garantía se
 * cerró, el cliente pasó un año sin que nadie lo llamara y, si el sistema le
 * falló en ese tiempo, llamó a otro. El mes de margen es el aviso: da tiempo a
 * cotizar, cuadrar la visita y facturar el mantenimiento ANTES del aniversario.
 * Ese mes es todo el valor del aviso; a los 12 sería un obituario.
 *
 * UN MENSAJE, NO UNO POR PROYECTO. Una empresa de mantenimiento entrega por
 * campañas —seis tableros de la misma cadena la misma semana—, así que once
 * meses después esos seis cumplen a la vez. Seis WhatsApp consecutivos al mismo
 * número es exactamente el patrón por el que WhatsApp restringe una línea, y
 * además se leen peor que una lista.
 *
 * DOS FRENOS CONTRA LA REPETICIÓN, y hacen falta los dos:
 *
 *   1. `aviso_11m_at` en el proyecto. Es el freno bueno: se sella al armar el
 *      mensaje y la consulta descarta lo ya sellado, así que un proyecto sale
 *      UNA vez en su vida. Además queda constancia consultable —el dueño puede
 *      ver en la ficha que ya se le avisó— en vez de vivir escondida en la cola.
 *   2. La huella de la cola, con los ids del lote y un año de vigencia. Cubre
 *      la ventana entre que se arma el mensaje y se sella: si el sellado falla
 *      (base ocupada, permiso), la huella impide que el mismo lote salga otra
 *      vez mañana.
 *
 * VENTANA DE DOS DÍAS (11 meses ↔ 11 meses y un día). El corte natural sería el
 * día exacto, pero entonces un día que el comando no corra —un deploy, el
 * servidor apagado, la caída de facturación de agosto— pierde para siempre los
 * proyectos de esa fecha: al día siguiente ya no están en la ventana y nadie
 * los vuelve a mirar. Con el día extra el aviso se recupera solo, y no duplica
 * porque `aviso_11m_at` ya está sellado.
 *
 * TODAVÍA NO HAY PANTALLA DE PROYECTOS. Los proyectos se cargan por importación
 * o a mano en la base; si la tabla está vacía este aviso no manda nada, y el
 * botón «Probar» lo dice con esas palabras en vez de inventar un ejemplo.
 */
class MantenimientoAnualAviso implements Aviso
{
    /** Meses tras la entrega en que se avisa. */
    private const MESES = 11;

    /** Cuántos proyectos se detallan; el resto va en una línea final. */
    private const MAX_LINEAS = 6;

    /** Tope del lote: una importación masiva no puede armar un mensaje infinito. */
    private const MAX_PROYECTOS = 60;

    private const TABLA = 'innomax_proyectos';

    public static function clave(): string { return 'mantenimiento_anual'; }

    public static function titulo(): string { return 'Mantenimiento anual (11 meses de entregado)'; }

    public static function descripcion(): string
    {
        return 'Te avisa cuando un proyecto entregado cumple 11 meses, con un mes de margen para cotizar y vender el mantenimiento anual antes del aniversario. Sale una sola vez por proyecto.';
    }

    public static function publico(): string { return 'dueno'; }

    public static function porDefecto(): bool { return true; }

    public static function frecuencia(): string { return 'diario'; }

    public static function mensajes(int $companyId, bool $ejemplo = false): array
    {
        try {
            $destino = WhatsApp::destino($companyId);
            if (! $destino) return [];

            if (! Schema::hasTable(self::TABLA)) {
                return $ejemplo
                    ? [self::sinDatos($destino, 'Esta instancia no tiene instalado el módulo de proyectos, así que este aviso no se enviaría nunca.')]
                    : [];
            }

            $proyectos = self::cumplenHoy($companyId);

            if ($ejemplo) return self::ejemplo($companyId, $destino, $proyectos);

            if (! $proyectos) return [];

            $mensaje = self::mensaje($destino, $proyectos);

            // Se sella DESPUÉS de tener el texto armado: si armarlo fallara, el
            // proyecto seguiría sin marcar y volvería a entrar mañana. El orden
            // inverso —sellar y luego construir— convierte un error de formato
            // en un aviso que ya nunca sale.
            self::sellar($companyId, array_column($proyectos, 'id'));

            return [$mensaje];
        } catch (\Throwable $e) {
            // El contrato manda: uno roto no puede impedir los demás avisos.
            return [];
        }
    }

    /**
     * Proyectos entregados hace 11 meses (con el día de gracia) y sin avisar.
     *
     * `subMonthsNoOverflow` y no `subMonths`: con el desbordamiento por defecto,
     * un 31 de julio menos 11 meses cae en «31 de agosto» del año anterior, que
     * no existe, y Carbon lo empuja al 1 de septiembre — la ventana se movería
     * un día justo en los meses cortos y el proyecto se saltaría el aviso.
     */
    private static function cumplenHoy(int $companyId): array
    {
        $hasta = now()->startOfDay()->subMonthsNoOverflow(self::MESES);
        $desde = (clone $hasta)->subDay();

        // DB::table() no aplica el scope de Eloquent: el company_id va a mano,
        // aquí y dentro de cada join.
        $q = DB::table(self::TABLA . ' as p')
            ->where('p.company_id', $companyId)
            ->whereNotNull('p.entregado_at')
            ->whereBetween('p.entregado_at', [$desde->toDateString(), $hasta->toDateString()])
            ->select(['p.id', 'p.codigo', 'p.nombre', 'p.entregado_at']);

        if (Schema::hasColumn(self::TABLA, 'aviso_11m_at')) {
            $q->whereNull('p.aviso_11m_at');
        }

        // El nombre del cliente y el de la sede son lo que hace accionable el
        // aviso: sin ellos el dueño lee un código de proyecto y tiene que ir al
        // sistema a averiguar a quién llamar.
        if (Schema::hasTable('customers')) {
            $q->leftJoin('customers as c', function ($j) use ($companyId) {
                $j->on('c.id', '=', 'p.cliente_id')->where('c.company_id', $companyId);
            })->addSelect(['c.customer_name as cliente']);
        }
        if (Schema::hasTable('innomax_sedes') && Schema::hasColumn(self::TABLA, 'sede_id')) {
            $q->leftJoin('innomax_sedes as s', function ($j) use ($companyId) {
                $j->on('s.id', '=', 'p.sede_id')->where('s.company_id', $companyId);
            })->addSelect(['s.nombre as sede']);
        }

        $filas = $q->orderBy('p.entregado_at')->orderBy('p.id')->limit(self::MAX_PROYECTOS)->get();

        $out = [];
        foreach ($filas as $f) {
            $out[] = [
                'id'         => (int) $f->id,
                'codigo'     => trim((string) ($f->codigo ?? '')),
                'nombre'     => trim((string) ($f->nombre ?? '')),
                'entregado'  => (string) $f->entregado_at,
                'cliente'    => trim((string) ($f->cliente ?? '')),
                'sede'       => trim((string) ($f->sede ?? '')),
            ];
        }
        return $out;
    }

    /** Deja constancia en el proyecto de que ya se avisó. No lanza. */
    private static function sellar(int $companyId, array $ids): void
    {
        try {
            if (! $ids || ! Schema::hasColumn(self::TABLA, 'aviso_11m_at')) return;

            DB::table(self::TABLA)
                ->where('company_id', $companyId)   // sin scope de tenant: a mano
                ->whereIn('id', $ids)
                ->update(['aviso_11m_at' => now(), 'updated_at' => now()]);
        } catch (\Throwable $e) {
            // Se pierde la constancia, no el aviso: la huella de la cola ya
            // impide que el mismo lote se repita durante un año.
            Log::warning("MantenimientoAnualAviso: no se pudo sellar aviso_11m_at (empresa {$companyId}): " . $e->getMessage());
        }
    }

    private static function mensaje(string $destino, array $proyectos): array
    {
        $total   = count($proyectos);
        $muestra = array_slice($proyectos, 0, self::MAX_LINEAS);

        $l = [];
        $l[] = $total === 1
            ? '🗓️ *Mantenimiento anual* — un proyecto cumple 11 meses'
            : '🗓️ *Mantenimiento anual* — ' . $total . ' proyectos cumplen 11 meses';
        $l[] = '';

        foreach ($muestra as $i => $p) {
            $titulo = $p['nombre'] !== '' ? mb_substr($p['nombre'], 0, 90) : ($p['codigo'] ?: 'Proyecto sin nombre');
            $l[] = ($total === 1 ? '' : ($i + 1) . '. ') . '*' . $titulo . '*'
                . ($p['codigo'] !== '' && $p['nombre'] !== '' ? ' (' . mb_substr($p['codigo'], 0, 32) . ')' : '');

            $quien = [];
            if ($p['cliente'] !== '') $quien[] = mb_substr($p['cliente'], 0, 60);
            if ($p['sede'] !== '')    $quien[] = mb_substr($p['sede'], 0, 60);
            if ($quien) $l[] = '   ' . implode(' · ', $quien);

            $l[] = '   Entregado el ' . self::fecha($p['entregado']) . ' — el año se cumple el ' . self::aniversario($p['entregado']) . '.';
        }

        if ($total > self::MAX_LINEAS) {
            $l[] = '';
            $l[] = '…y ' . ($total - self::MAX_LINEAS) . ' más con la misma fecha de entrega.';
        }

        $l[] = '';
        $l[] = $total === 1
            ? '👉 Te queda un mes para cotizar el mantenimiento antes del aniversario.'
            : '👉 Te queda un mes para cotizarles el mantenimiento antes del aniversario.';

        // La huella se arma con los ids del lote: mismo lote, mismo mensaje, y
        // no se repite. Un año de vigencia porque el ciclo de este aviso ES
        // anual: cualquier plazo más corto lo dejaría salir dos veces.
        $ids = array_column($proyectos, 'id');
        sort($ids);

        return [
            'numero'       => $destino,
            'texto'        => implode("\n", $l),
            'dedupe'       => 'mantenimiento_anual:' . md5(implode(',', $ids)),
            'dedupe_horas' => 24 * 365,
        ];
    }

    /**
     * El ejemplo dice la verdad del sistema, sea cual sea:
     *   · hay proyectos cumpliendo hoy → el mensaje real, tal cual;
     *   · no los hay pero sí entregas registradas → cuál es el próximo y cuándo;
     *   · no hay ninguna entrega cargada → se dice, sin fabricar un proyecto.
     *
     * En modo ejemplo NO se sella nada: probar el aviso no puede consumir el
     * único envío que a ese proyecto le corresponde en su vida.
     */
    private static function ejemplo(int $companyId, string $destino, array $proyectos): array
    {
        if ($proyectos) {
            $m = self::mensaje($destino, $proyectos);
            $m['texto']        = '[PRUEBA] ' . $m['texto'];
            $m['dedupe']       = null;   // el botón «Probar» debe funcionar siempre
            $m['dedupe_horas'] = 0;
            return [$m];
        }

        $siguiente = self::proximo($companyId);
        if ($siguiente) {
            $nombre = $siguiente['nombre'] !== '' ? $siguiente['nombre'] : ($siguiente['codigo'] ?: 'un proyecto');
            return [self::sinDatos($destino,
                'Hoy ningún proyecto cumple 11 meses. El próximo es *' . mb_substr($nombre, 0, 70) . '*'
                . ($siguiente['cliente'] !== '' ? ' (' . mb_substr($siguiente['cliente'], 0, 50) . ')' : '')
                . ', entregado el ' . self::fecha($siguiente['entregado'])
                . ': te avisaré el ' . self::fecha($siguiente['avisa']) . '.'
            )];
        }

        return [self::sinDatos($destino,
            'No hay ningún proyecto con fecha de entrega registrada, así que este aviso no tiene de dónde salir. '
            . 'En cuanto se carguen los proyectos entregados, empezará a avisarte a los 11 meses de cada uno.'
        )];
    }

    /**
     * El próximo proyecto que disparará el aviso, para que el ejemplo diga una
     * fecha real y no una promesa. Ya avisados y ya vencidos quedan fuera: no
     * son «el próximo».
     */
    private static function proximo(int $companyId): ?array
    {
        try {
            $corte = now()->startOfDay()->subMonthsNoOverflow(self::MESES);

            $q = DB::table(self::TABLA . ' as p')
                ->where('p.company_id', $companyId)   // sin scope de tenant: a mano
                ->whereNotNull('p.entregado_at')
                ->where('p.entregado_at', '>', $corte->toDateString())
                ->select(['p.id', 'p.codigo', 'p.nombre', 'p.entregado_at']);

            if (Schema::hasColumn(self::TABLA, 'aviso_11m_at')) $q->whereNull('p.aviso_11m_at');

            if (Schema::hasTable('customers')) {
                $q->leftJoin('customers as c', function ($j) use ($companyId) {
                    $j->on('c.id', '=', 'p.cliente_id')->where('c.company_id', $companyId);
                })->addSelect(['c.customer_name as cliente']);
            }

            $f = $q->orderBy('p.entregado_at')->first();
            if (! $f) return null;

            return [
                'codigo'    => trim((string) ($f->codigo ?? '')),
                'nombre'    => trim((string) ($f->nombre ?? '')),
                'cliente'   => trim((string) ($f->cliente ?? '')),
                'entregado' => (string) $f->entregado_at,
                'avisa'     => self::enMeses((string) $f->entregado_at, self::MESES),
            ];
        } catch (\Throwable $e) {
            return null;
        }
    }

    private static function sinDatos(string $destino, string $texto): array
    {
        return [
            'numero'       => $destino,
            'texto'        => 'Prueba de aviso — Mantenimiento anual. ' . $texto,
            'dedupe'       => null,
            'dedupe_horas' => 0,
        ];
    }

    /** Fecha legible; si la que hay no se entiende, se devuelve tal cual. */
    private static function fecha(string $v): string
    {
        try {
            return \Carbon\Carbon::parse($v)->format('d/m/Y');
        } catch (\Throwable $e) {
            return $v;
        }
    }

    private static function aniversario(string $entregado): string
    {
        return self::fecha(self::enMeses($entregado, 12));
    }

    /** La misma fecha, N meses después, sin desbordar de mes (ver cumplenHoy). */
    private static function enMeses(string $v, int $meses): string
    {
        try {
            return \Carbon\Carbon::parse($v)->addMonthsNoOverflow($meses)->toDateString();
        } catch (\Throwable $e) {
            return $v;
        }
    }
}
