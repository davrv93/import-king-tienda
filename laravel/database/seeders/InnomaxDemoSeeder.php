<?php

namespace Database\Seeders;

use Illuminate\Database\Seeder;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Semilla de DEMOSTRACIÓN del módulo INNOMAX (post-venta de sistemas de
 * seguridad: CCTV, contra incendios, control de acceso, redes y energía).
 *
 * ⚠️ TODO LO QUE SIEMBRA ESTE ARCHIVO ES UN EJEMPLO PARA UNA DEMOSTRACIÓN
 * COMERCIAL. No es la operación real de ningún cliente, ni sale de ningún
 * sistema de INNOMAX: los nombres de cliente y sede son los que aparecen en la
 * propuesta, y las cantidades están puestas a mano para que la pantalla se vea
 * como la lámina. NO CORRER EN UNA INSTANCIA PRODUCTIVA.
 *
 * Por esa misma razón NO se inventan RUC, teléfonos ni correos de las empresas
 * mencionadas: un dato de contacto falso con pinta de real es el que termina
 * copiado a una factura. Se siembra el nombre y nada más.
 *
 *   php artisan db:seed --class=Database\\Seeders\\InnomaxDemoSeeder --force
 *
 * La empresa se elige con INNOMAX_COMPANY_ID; sin eso, la primera activa.
 *
 * IDEMPOTENTE: todo entra por updateOrInsert contra una clave natural
 * (empresa + código/nombre), así que correrlo dos veces deja exactamente los
 * mismos registros. Una semilla que duplica al reejecutarse es una trampa:
 * el día de la demo aparecen 24 tickets abiertos en vez de 12 y el número de
 * la lámina deja de cuadrar.
 */
class InnomaxDemoSeeder extends Seeder
{
    /** Marca para reconocer (y poder limpiar a mano) lo sembrado aquí. */
    private const MARCA = '[demo-innomax]';

    /**
     * Nombres candidatos de cada tabla del módulo.
     *
     * El esquema lo crea la migración del módulo, que puede haber quedado con
     * los nombres en español o en inglés. Se resuelve por lo que EXISTE en la
     * base en vez de fijar un nombre: si el seeder asume uno y la migración
     * usó el otro, la demo se cae con "relation does not exist" delante del
     * cliente. Si no existe ninguno, se avisa y se sale sin tocar nada.
     */
    private const TABLAS = [
        'sedes'          => ['innomax_sedes', 'innomax_sites'],
        'sistemas'       => ['innomax_sistemas', 'innomax_systems'],
        'equipos'        => ['innomax_equipos', 'innomax_equipment'],
        'tickets'        => ['innomax_tickets'],
        'mantenimientos' => ['innomax_mantenimientos', 'innomax_maintenances'],
        'proyectos'      => ['innomax_proyectos', 'innomax_projects'],
    ];

    /** Cache de columnas reales por tabla (una consulta al catálogo por tabla). */
    private array $columnas = [];

    public function run(): void
    {
        $companyId = $this->empresa();
        if (! $companyId) {
            $this->command?->warn('INNOMAX: no hay empresa donde sembrar; nada que hacer.');
            return;
        }

        $t = [];
        foreach (self::TABLAS as $clave => $candidatas) {
            $t[$clave] = $this->tabla($candidatas);
        }
        if (! $t['sedes'] || ! $t['tickets']) {
            $this->command?->warn('INNOMAX: faltan las tablas del módulo; corre las migraciones primero.');
            return;
        }

        // Fecha de referencia. El año del correlativo y el mes de los tickets
        // salen de aquí, no de constantes: así la demo sigue diciendo "este
        // mes" el año que viene, sin volver a tocar el seeder. Con la fecha de
        // hoy (2026) los códigos salen tal cual la lámina: INC-2026-00XX.
        $hoy  = now();
        $anio = (int) $hoy->format('Y');

        $clientes = $this->sembrarClientes($companyId);
        $sedes    = $this->sembrarSedes($companyId, $t['sedes'], $clientes);
        $sistemas = $this->sembrarSistemas($companyId, $t['sistemas']);
        $equipos  = $this->sembrarEquipos($companyId, $t['equipos'], $sedes, $sistemas);

        $tickets = $this->sembrarTickets($companyId, $t['tickets'], $clientes, $sedes, $sistemas, $hoy, $anio);

        $this->sembrarMantenimientos($companyId, $t['mantenimientos'], $sedes);
        $this->sembrarProyecto($companyId, $t['proyectos'], $clientes, $sedes, $hoy);

        $this->command?->info(sprintf(
            'INNOMAX (datos de EJEMPLO) → empresa %d · %d sedes · %d equipos · %d tickets del mes (%d abiertos)',
            $companyId,
            count($sedes),
            $equipos,
            $tickets['total'],
            $tickets['abiertos']
        ));
    }

    // ─────────────────────────────────────────────────────────────────────
    //  Clientes
    // ─────────────────────────────────────────────────────────────────────

    /** @return array<string,int|null> nombre corto => customer_id */
    private function sembrarClientes(int $companyId): array
    {
        if (! Schema::hasTable('customers')) return ['diamante' => null, 'openplaza' => null];

        $ids = [];
        $catalogo = [
            'diamante'  => ['Pesquera Diamante', 'INNX-C001'],
            'openplaza' => ['Open Plaza',        'INNX-C002'],
        ];

        foreach ($catalogo as $clave => [$nombre, $codigo]) {
            // DB::table() NO aplica el scope de tenant de Eloquent: el
            // company_id va a mano en la clave de búsqueda, o el seeder
            // encontraría (y pisaría) el cliente homónimo de otra empresa.
            $claves = ['company_id' => $companyId, 'customer_name' => $nombre];
            $datos  = [
                'code'     => $codigo,
                'source'   => 'demo-innomax',
                'status'   => 'activo',
                'notes'    => self::MARCA . ' cliente de ejemplo para la demo de INNOMAX',
                // customer_document / phone / email se dejan vacíos a
                // propósito: ver la nota de la cabecera sobre datos inventados.
                'updated_at' => now(),
            ];
            $ids[$clave] = $this->guardar('customers', $claves, $datos);
        }

        return $ids;
    }

    // ─────────────────────────────────────────────────────────────────────
    //  Sedes
    // ─────────────────────────────────────────────────────────────────────

    /** @return array<string,int|null> clave corta => id de sede */
    private function sembrarSedes(int $companyId, string $tabla, array $clientes): array
    {
        $catalogo = [
            'callao'    => ['SED-CAL', 'Callao',    'diamante',  'Callao',    'Callao'],
            'supe'      => ['SED-SUP', 'Supe',      'diamante',  'Barranca',  'Lima'],
            'malabrigo' => ['SED-MAL', 'Malabrigo', 'diamante',  'Ascope',    'La Libertad'],
            'mollendo'  => ['SED-MOL', 'Mollendo',  'diamante',  'Islay',     'Arequipa'],
            'angamos'   => ['SED-ANG', 'Angamos',   'openplaza', 'Miraflores','Lima'],
        ];

        $ids = [];
        foreach ($catalogo as $clave => [$codigo, $nombre, $cliente, $provincia, $departamento]) {
            $ids[$clave] = $this->guardar($tabla,
                ['company_id' => $companyId, 'codigo' => $codigo, 'code' => $codigo],
                [
                    'nombre'       => $nombre,
                    'name'         => $nombre,
                    // cliente_id es el nombre real de la columna (FK lógica a
                    // customers); customer_id queda como alias por si la
                    // instalación la nombró así.
                    'cliente_id'   => $clientes[$cliente] ?? null,
                    'customer_id'  => $clientes[$cliente] ?? null,
                    'cliente'      => $cliente === 'diamante' ? 'Pesquera Diamante' : 'Open Plaza',
                    'provincia'    => $provincia,
                    'departamento' => $departamento,
                    'activo'       => true,
                    'is_active'    => true,
                    'notas'        => self::MARCA,
                    'notes'        => self::MARCA,
                    'updated_at'   => now(),
                ]
            );
        }

        return $ids;
    }

    // ─────────────────────────────────────────────────────────────────────
    //  Sistemas
    // ─────────────────────────────────────────────────────────────────────

    /** @return array<string,int|null> clave corta => id de sistema */
    private function sembrarSistemas(int $companyId, ?string $tabla): array
    {
        $catalogo = [
            'cctv'      => ['SIS-CCTV', 'CCTV'],
            'incendios' => ['SIS-CINC', 'Contra incendios'],
            'acceso'    => ['SIS-ACC',  'Control de acceso'],
            'redes'     => ['SIS-RED',  'Redes / Fibra óptica'],
            'ups'       => ['SIS-UPS',  'UPS / Energía'],
        ];

        // Sin tabla de sistemas el módulo los guarda como texto en el ticket;
        // se devuelven los ids en null y el resto del seeder sigue igual.
        if (! $tabla) return array_map(fn () => null, $catalogo);

        $ids = [];
        $orden = 0;
        foreach ($catalogo as $clave => [$codigo, $nombre]) {
            // El orden se siembra explícito porque el bot de WhatsApp numera
            // esta lista: si el orden cambiara entre consultas, el «2» del
            // cliente sería un sistema distinto al que quiso reportar.
            $orden += 10;
            $ids[$clave] = $this->guardar($tabla,
                ['company_id' => $companyId, 'codigo' => $codigo, 'code' => $codigo],
                [
                    'nombre'     => $nombre,
                    'name'       => $nombre,
                    'orden'      => $orden,
                    'activo'     => true,
                    'is_active'  => true,
                    'updated_at' => now(),
                ]
            );
        }

        return $ids;
    }

    // ─────────────────────────────────────────────────────────────────────
    //  Equipos
    // ─────────────────────────────────────────────────────────────────────

    /**
     * ~340 equipos repartidos por sede y sistema.
     *
     * La matriz va escrita a mano y no calculada por porcentaje: las
     * proporciones tienen que resistir la mirada de un instalador (una planta
     * grande lleva decenas de cámaras y un par de UPS, nunca al revés), y un
     * reparto automático produce números que se ven sintéticos. Los modelos
     * son descripciones genéricas a propósito: poner marcas reales sería
     * afirmar un parque instalado que nadie ha verificado.
     *
     * @return int equipos sembrados
     */
    private function sembrarEquipos(int $companyId, ?string $tabla, array $sedes, array $sistemas): int
    {
        if (! $tabla) return 0;

        // sede => [cctv, incendios, acceso, redes, ups]
        $matriz = [
            'callao'    => [68, 24, 16, 20, 8],   // 136 — planta principal
            'supe'      => [31, 12,  9,  9, 3],   //  64
            'malabrigo' => [26, 10,  7,  7, 3],   //  53
            'mollendo'  => [20,  8,  6,  6, 2],   //  42
            'angamos'   => [20,  8,  7,  6, 4],   //  45 — centro comercial
        ];                                        // total 340

        $tipos = [
            'cctv'      => ['CAM', 'Cámara IP domo'],
            'incendios' => ['DET', 'Detector de humo direccionable'],
            'acceso'    => ['ACC', 'Lectora de proximidad'],
            'redes'     => ['RED', 'Switch de fibra 24 puertos'],
            'ups'       => ['UPS', 'UPS 3 kVA'],
        ];
        $claves = array_keys($tipos);

        $total = 0;
        foreach ($matriz as $sede => $cantidades) {
            $prefijo = strtoupper(substr($sede, 0, 3));
            foreach ($cantidades as $i => $cantidad) {
                $sistema = $claves[$i];
                [$sigla, $descripcion] = $tipos[$sistema];

                for ($n = 1; $n <= $cantidad; $n++) {
                    $codigo = sprintf('%s-%s-%03d', $prefijo, $sigla, $n);
                    $this->guardar($tabla,
                        ['company_id' => $companyId, 'codigo' => $codigo, 'code' => $codigo],
                        [
                            'nombre'      => $descripcion . ' ' . $n,
                            'name'        => $descripcion . ' ' . $n,
                            'sede_id'     => $sedes[$sede] ?? null,
                            'site_id'     => $sedes[$sede] ?? null,
                            'sistema_id'  => $sistemas[$sistema] ?? null,
                            'system_id'   => $sistemas[$sistema] ?? null,
                            'sistema'     => $sistema,
                            'estado'      => 'operativo',
                            'status'      => 'operativo',
                            'updated_at'  => now(),
                        ]
                    );
                    $total++;
                }
            }
        }

        return $total;
    }

    // ─────────────────────────────────────────────────────────────────────
    //  Tickets
    // ─────────────────────────────────────────────────────────────────────

    /**
     * 128 tickets del mes: 12 abiertos (6 pendientes / 4 en evaluación / 2 en
     * proceso) y 116 ya resueltos.
     *
     * POR QUÉ DOS SERIES: la lámina fija el ticket más reciente en
     * INC-2026-0087, y 128 incidencias del mes no caben debajo de ese número.
     * Se reparte como se reparte de verdad en post-venta: 87 incidencias (INC,
     * las 12 abiertas + 75 cerradas) y 41 requerimientos programados (REQ,
     * todos cerrados). 12 + 75 + 41 = 128, y el correlativo INC más alto sigue
     * siendo el 0087 de la lámina.
     *
     * @return array{total:int, abiertos:int}
     */
    private function sembrarTickets(
        int $companyId,
        string $tabla,
        array $clientes,
        array $sedes,
        array $sistemas,
        \Illuminate\Support\Carbon $hoy,
        int $anio
    ): array {
        // Los 4 primeros son, en este orden, los de la lámina.
        // [correlativo, cliente, sede, sistema, asunto, estado, horas de antigüedad]
        $abiertos = [
            [87, 'diamante',  'callao',    'cctv',      'Cámara sin imagen',    'evaluacion',  3],
            [86, 'diamante',  'supe',      'incendios', 'Detector no responde', 'proceso',     9],
            [85, 'openplaza', 'angamos',   'cctv',      'Imagen borrosa',       'pendiente',  21],
            [84, 'diamante',  'malabrigo', 'redes',     'Sin conectividad',     'evaluacion', 30],
            // Resto de la bandeja, hasta cerrar 6 / 4 / 2.
            [83, 'openplaza', 'angamos',   'acceso',    'Lectora intermitente en ingreso de personal', 'pendiente',  44],
            [82, 'diamante',  'callao',    'ups',       'UPS en alarma de batería',                    'proceso',    52],
            [81, 'diamante',  'mollendo',  'cctv',      'Grabación no disponible en un canal',         'pendiente',  67],
            [80, 'diamante',  'callao',    'incendios', 'Falsa alarma recurrente en zona 4',           'evaluacion', 76],
            [79, 'openplaza', 'angamos',   'redes',     'Enlace de fibra con pérdidas',                'pendiente',  91],
            [78, 'diamante',  'supe',      'cctv',      'Cámara desalineada tras maniobra',            'pendiente', 104],
            [77, 'diamante',  'malabrigo', 'acceso',    'Puerta no libera con tarjeta',                'evaluacion',118],
            [76, 'diamante',  'mollendo',  'cctv',      'Domo sin movimiento (PTZ)',                   'pendiente', 133],
        ];

        foreach ($abiertos as [$n, $cliente, $sede, $sistema, $asunto, $estado, $horas]) {
            $creado = $hoy->copy()->subHours($horas);
            $this->guardarTicket($tabla, $companyId, sprintf('INC-%d-%04d', $anio, $n), [
                'cliente'  => $cliente, 'sede' => $sede, 'sistema' => $sistema,
                'asunto'   => $asunto,  'estado' => $estado, 'tipo' => 'incidencia',
                'creado'   => $creado,  'resuelto' => null,
            ], $clientes, $sedes, $sistemas);
        }

        // ── Cerrados del mes ─────────────────────────────────────────────
        // Se reparten por el mes en curso hacia atrás, con un tiempo de
        // atención de horas (no de días): es una demo de post-venta, y un
        // cierre a los 20 días contaría justo lo contrario de lo que vende.
        $reparto = [
            ['diamante',  'callao',    'cctv',      'Mantenimiento correctivo de cámara'],
            ['diamante',  'callao',    'incendios', 'Prueba de detectores por zona'],
            ['diamante',  'supe',      'cctv',      'Limpieza de domo y reenfoque'],
            ['diamante',  'malabrigo', 'redes',     'Reemplazo de patch cord en rack'],
            ['diamante',  'mollendo',  'acceso',    'Reprogramación de tarjetas de acceso'],
            ['openplaza', 'angamos',   'cctv',      'Reposición de canal de grabación'],
            ['openplaza', 'angamos',   'ups',       'Cambio de banco de baterías'],
            ['diamante',  'callao',    'acceso',    'Ajuste de horario en controladora'],
        ];

        $inicioMes = $hoy->copy()->startOfMonth();
        $minutosDelMes = max(1, $inicioMes->diffInMinutes($hoy));

        $cerrados = 0;
        // 75 incidencias cerradas (0075 → 0001) + 41 requerimientos (REQ).
        foreach ([['INC', 75, 'incidencia'], ['REQ', 41, 'requerimiento']] as [$serie, $cantidad, $tipo]) {
            for ($n = $cantidad; $n >= 1; $n--) {
                $caso = $reparto[($cerrados + $n) % count($reparto)];
                // Distribución determinista dentro del mes: sin random, para
                // que reejecutar el seeder no mueva las fechas y la demo se
                // vea igual en cada ensayo.
                $creado  = $inicioMes->copy()->addMinutes((int) round($minutosDelMes * (($cerrados + 1) / 117)));
                $resuelto = $creado->copy()->addHours(2 + (($cerrados * 3) % 22));
                if ($resuelto->greaterThan($hoy)) $resuelto = $hoy->copy();

                // 'resuelta' en femenino: es el estado terminal de la lista
                // blanca del panel (InnomaxController::ESTADO_CERRADO). Con
                // 'resuelto' estos 116 tickets se contarían como ABIERTOS y el
                // KPI de la demo diría 128 incidencias pendientes.
                $this->guardarTicket($tabla, $companyId, sprintf('%s-%d-%04d', $serie, $anio, $n), [
                    'cliente' => $caso[0], 'sede' => $caso[1], 'sistema' => $caso[2],
                    'asunto'  => $caso[3], 'estado' => 'resuelta', 'tipo' => $tipo,
                    'creado'  => $creado,  'resuelto' => $resuelto,
                ], $clientes, $sedes, $sistemas);
                $cerrados++;
            }
        }

        return ['total' => count($abiertos) + $cerrados, 'abiertos' => count($abiertos)];
    }

    /** Inserta/actualiza un ticket por su código (clave natural del módulo). */
    private function guardarTicket(string $tabla, int $companyId, string $codigo, array $d, array $clientes, array $sedes, array $sistemas): void
    {
        $this->guardar($tabla,
            ['company_id' => $companyId, 'codigo' => $codigo, 'code' => $codigo, 'numero' => $codigo],
            [
                'cliente_id'  => $clientes[$d['cliente']] ?? null,
                'customer_id' => $clientes[$d['cliente']] ?? null,
                'cliente'     => $d['cliente'] === 'diamante' ? 'Pesquera Diamante' : 'Open Plaza',
                'sede_id'     => $sedes[$d['sede']] ?? null,
                'site_id'     => $sedes[$d['sede']] ?? null,
                'sistema_id'  => $sistemas[$d['sistema']] ?? null,
                'system_id'   => $sistemas[$d['sistema']] ?? null,
                'sistema'     => $this->nombreSistema($d['sistema']),
                // 'falla' es la columna que el panel muestra como asunto de la
                // fila; los otros nombres quedan por si la instalación la
                // bautizó distinto (soloColumnasReales descarta lo que no hay).
                'falla'       => $d['asunto'],
                'asunto'      => $d['asunto'],
                'titulo'      => $d['asunto'],
                'title'       => $d['asunto'],
                'descripcion' => $d['asunto'] . ' — ' . self::MARCA,
                'estado'      => $d['estado'],
                'status'      => $d['estado'],
                'tipo'        => $d['tipo'],
                // Estos tickets de ejemplo no entraron por el bot: el canal es
                // 'manual', que es la verdad de una carga de demostración.
                'canal'       => 'manual',
                'prioridad'   => $d['sistema'] === 'incendios' ? 'alta' : 'media',
                'created_at'  => $d['creado'],
                'abierto_at'  => $d['creado'],
                'reportado_at'=> $d['creado'],
                // cerrado_at es lo que lee el panel para el tiempo de atención;
                // resuelto_at/resolved_at son alias de otras instalaciones.
                'cerrado_at'  => $d['resuelto'],
                'resuelto_at' => $d['resuelto'],
                'resolved_at' => $d['resuelto'],
                'updated_at'  => $d['resuelto'] ?: $d['creado'],
            ]
        );
    }

    private function nombreSistema(string $clave): string
    {
        return [
            'cctv'      => 'CCTV',
            'incendios' => 'Contra incendios',
            'acceso'    => 'Control de acceso',
            'redes'     => 'Redes / Fibra óptica',
            'ups'       => 'UPS / Energía',
        ][$clave] ?? $clave;
    }

    // ─────────────────────────────────────────────────────────────────────
    //  Mantenimientos y proyecto
    // ─────────────────────────────────────────────────────────────────────

    private function sembrarMantenimientos(int $companyId, ?string $tabla, array $sedes): void
    {
        if (! $tabla) return;

        // Fechas de la propuesta, tal cual: son el gancho de la lámina de
        // «próximos mantenimientos» y no deben moverse con la fecha de hoy.
        $plan = [
            ['callao',    '2026-12-15', 'Mantenimiento preventivo semestral'],
            ['supe',      '2026-12-18', 'Mantenimiento preventivo semestral'],
            ['malabrigo', '2026-12-20', 'Mantenimiento preventivo semestral'],
            ['angamos',   '2027-03-10', 'Mantenimiento preventivo anual'],
        ];

        foreach ($plan as [$sede, $fecha, $descripcion]) {
            // La clave natural es (empresa, sede, fecha programada): sin la
            // fecha dentro de la clave, las cuatro visitas de una misma sede se
            // pisarían entre sí y la agenda quedaría con una sola línea.
            $this->guardar($tabla,
                ['company_id' => $companyId, 'sede_id' => $sedes[$sede] ?? null, 'site_id' => $sedes[$sede] ?? null,
                 'programado_para' => $fecha, 'fecha' => $fecha],
                [
                    'programado_para'  => $fecha,
                    'fecha_programada' => $fecha,
                    'scheduled_at'     => $fecha,
                    'descripcion'      => $descripcion,
                    'titulo'           => $descripcion,
                    'tipo'             => 'preventivo',
                    'estado'           => 'programado',
                    'status'           => 'programado',
                    'notas'            => self::MARCA,
                    'notes'            => self::MARCA,
                    'updated_at'       => now(),
                ]
            );
        }
    }

    /**
     * Un proyecto entregado hace 11 meses EXACTOS.
     *
     * El recordatorio de aniversario (renovación / mantenimiento del año) se
     * dispara al cumplirse los 12: con la entrega a 11 meses se puede
     * demostrar en vivo adelantando un mes, en vez de esperar un año o de
     * falsear la fecha el día de la reunión.
     */
    private function sembrarProyecto(int $companyId, ?string $tabla, array $clientes, array $sedes, \Illuminate\Support\Carbon $hoy): void
    {
        if (! $tabla) return;

        $entregado = $hoy->copy()->subMonthsNoOverflow(11)->startOfDay();

        $this->guardar($tabla,
            ['company_id' => $companyId, 'codigo' => 'PRY-2025-014', 'code' => 'PRY-2025-014'],
            [
                'nombre'       => 'Implementación CCTV y control de acceso — Planta Callao',
                'name'         => 'Implementación CCTV y control de acceso — Planta Callao',
                'cliente_id'   => $clientes['diamante'] ?? null,
                'customer_id'  => $clientes['diamante'] ?? null,
                'cliente'      => 'Pesquera Diamante',
                'sede_id'      => $sedes['callao'] ?? null,
                'site_id'      => $sedes['callao'] ?? null,
                'estado'       => 'entregado',
                'status'       => 'entregado',
                'entregado_at' => $entregado,
                'delivered_at' => $entregado,
                // La tabla no tiene columna de notas: la marca va en la
                // descripción, que es donde sí queda visible que esto es demo.
                'descripcion'  => self::MARCA . ' entrega a 11 meses para demostrar el recordatorio de aniversario',
                'notas'        => self::MARCA . ' entrega a 11 meses para demostrar el recordatorio de aniversario',
                'notes'        => self::MARCA,
                'updated_at'   => now(),
            ]
        );
    }

    // ─────────────────────────────────────────────────────────────────────
    //  Utilidades
    // ─────────────────────────────────────────────────────────────────────

    /** Empresa destino: INNOMAX_COMPANY_ID o, si no, la primera activa. */
    private function empresa(): ?int
    {
        $id = (int) env('INNOMAX_COMPANY_ID', 0);
        if ($id > 0) {
            return DB::table('companies')->where('id', $id)->value('id') ? $id : null;
        }

        $q = DB::table('companies');
        if (Schema::hasColumn('companies', 'is_active')) $q->where('is_active', true);

        return $q->orderBy('id')->value('id');
    }

    /** Primer nombre de tabla que existe de verdad, o null. */
    private function tabla(array $candidatas): ?string
    {
        foreach ($candidatas as $nombre) {
            if (Schema::hasTable($nombre)) return $nombre;
        }
        return null;
    }

    /**
     * Deja solo las claves que son columnas REALES de la tabla.
     *
     * Las filas se escriben con los dos nombres posibles de cada campo
     * (codigo/code, nombre/name, estado/status…) y aquí se descarta lo que no
     * exista. Es lo que permite que el seeder sobreviva a que la migración del
     * módulo haya nombrado las columnas en español o en inglés, sin que este
     * archivo tenga que enterarse.
     */
    private function soloColumnasReales(string $tabla, array $fila): array
    {
        if (! isset($this->columnas[$tabla])) {
            $this->columnas[$tabla] = Schema::getColumnListing($tabla);
        }
        return array_intersect_key($fila, array_flip($this->columnas[$tabla]));
    }

    /**
     * updateOrInsert filtrado por columnas reales. Devuelve el id de la fila.
     *
     * OJO: DB::table() se salta el scope de tenant de Eloquent, así que el
     * company_id viaja SIEMPRE dentro de $claves (cuando la tabla lo tiene) y
     * la relectura del id vuelve a filtrar por él. Sin eso, dos empresas con
     * la misma sede "Callao" se pisarían la una a la otra.
     */
    private function guardar(string $tabla, array $claves, array $datos): ?int
    {
        $claves = $this->soloColumnasReales($tabla, $claves);
        if (! $claves) return null;

        // Si tras el filtrado no queda NINGUNA columna discriminante, la clave
        // se reduce a la empresa y updateOrInsert escribe siempre sobre la
        // misma fila: los 340 equipos entrarían como uno solo, pisado 340
        // veces, y nadie se enteraría porque no hay error. Mejor abortar y
        // decirlo que sembrar una demo silenciosamente mutilada.
        if (array_keys($claves) === ['company_id']) {
            $this->command?->warn("INNOMAX: {$tabla} no tiene columna de clave natural (codigo/numero); no se siembra.");
            return null;
        }

        // Un valor null en la clave nunca casa en SQL (`= NULL`), así que
        // updateOrInsert insertaría una fila nueva en cada corrida y la semilla
        // dejaría de ser idempotente.
        foreach ($claves as $columna => $valor) {
            if ($valor === null) {
                $this->command?->warn("INNOMAX: {$tabla} con {$columna} nulo en la clave; se omite esa fila.");
                return null;
            }
        }

        $datos = $this->soloColumnasReales($tabla, $datos);
        // created_at solo en el alta: reejecutar el seeder no debe reescribir
        // la fecha de creación de lo que ya estaba (salvo tickets, que la
        // traen a propósito porque ES el dato de la demo).
        if (! isset($datos['created_at']) && in_array('created_at', $this->columnas[$tabla], true)) {
            $existe = DB::table($tabla)->where($claves)->exists();
            if (! $existe) $datos['created_at'] = now();
        }

        DB::table($tabla)->updateOrInsert($claves, $datos);

        return (int) DB::table($tabla)->where($claves)->value('id') ?: null;
    }
}
