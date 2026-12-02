<?php
namespace App\Console;
use Illuminate\Console\Scheduling\Schedule;
use Illuminate\Foundation\Console\Kernel as ConsoleKernel;
class Kernel extends ConsoleKernel
{
    protected $commands = [
        \App\Console\Commands\SendPendingSunatDocuments::class,
        \App\Console\Commands\KardexRegularizar::class,
        \App\Console\Commands\EuleSyncDuckdb::class,
        \App\Console\Commands\BackupRun::class,
    ];
    protected function schedule(Schedule $schedule) {
        // Cada 10 min (antes 5, antes 1): en un EC2 de 2 vCPU cada corrida
        // bootea Laravel + lista pendientes en 5 tablas + firma XML — era
        // carga de CPU sostenida. SUNAT igual tarda; 10 min es suficiente y
        // withOverlapping sigue evitando corridas en paralelo. Además el
        // scheduler solo corre en instancias CLIENTE (2026-08-26): en demos
        // y en el prod congelado el programa [scheduler] de supervisord
        // está detenido (autostart=false).
        $schedule->command('sunat:send-pending')->everyTenMinutes()->withoutOverlapping();
        // eule:sync-duckdb fuera del programador (27-09-2026, D5 del plan del
        // analista): en producción fallaba siempre —el contenedor no trae el
        // módulo duckdb de Python— y además iba con --company=1 fijo en bases
        // con varias empresas. Eule no lo echa en falta: fetchFromDuckDb()
        // devuelve null si el fichero no existe. El comando sigue registrado
        // para lanzarlo a mano; el cálculo por empresa lo hará pjg_analista.
        $schedule->command('backup:run')->dailyAt('03:15')->withoutOverlapping()->runInBackground();
        // Agenda de servicios: víspera (desde las 17 h) y 2 h antes; el sello
        // por fila hace idempotente cada corrida.
        $schedule->command('agenda:recordatorios')->everyTenMinutes()->withoutOverlapping();
        // Bitácora de accesos: retención 90 días (el disco del EC2 ya cobró una vez).
        $schedule->call(function () {
            try {
                if (\Illuminate\Support\Facades\Schema::hasTable('action_log')) {
                    \Illuminate\Support\Facades\DB::table('action_log')
                        ->where('created_at', '<', now()->subDays(90))->delete();
                }
            } catch (\Throwable $e) { /* la limpieza nunca es urgente */ }
        })->dailyAt('03:40')->name('permisos-bitacora-retencion');

        // Conciliación de stock multi-sucursal (product_stock ↔ product_lots,
        // FASE 1 de sucursales). Diagnóstico semanal: si hay diferencias las
        // anota en el log y por correo de errores — NO repara sola (con --apply
        // lo hace un humano tras revisar el conteo físico). Domingo 04:10 Lima:
        // fuera de horario de venta y antes del reporte matutino.
        $schedule->command('stock:conciliar')->weeklyOn(0, '4:10')->timezone('America/Lima')
            ->withoutOverlapping()->runInBackground()
            ->onFailure(function () { \Log::warning('stock:conciliar falló (ver output del schedule).'); });

        // QA Hub: corrida diaria de la matriz de pruebas. Solo si la instancia
        // lo habilita (QA_RUNNER_ENABLED): el backend de producción no lanza
        // Chrome. Pensado para la instancia de pruebas dedicada.
        $schedule->command('qa:run')
            ->dailyAt(config('qa.schedule_at', '03:30'))
            ->timezone('America/Lima')
            ->withoutOverlapping()
            ->runInBackground()
            ->when(function () { return (bool) config('qa.runner_enabled'); });

        // QA Hub: consumo de servicios con intervalo configurable por el usuario
        // (pantalla «Pruebas por módulo»). El cron llama cada minuto; el comando
        // decide si ya pasó el intervalo. Apagado por defecto: no consume nada
        // hasta que alguien encienda el automático con un intervalo.
        $schedule->command('qa:services')->everyMinute()->timezone('America/Lima')->withoutOverlapping();
        // Scoped a Boticalima (company 6): con REPORT_EMAIL global, un envío a
        // TODAS las empresas filtraría briefs ajenos a esos correos. 7:15 a.m. Perú.
        //
        // ÚNICA fuente del envío (2026-08-19). Antes existían ADEMÁS dos
        // entradas en el crontab del host (app_backend y pjg_staging_backend),
        // así que el reporte salía por duplicado. Se eliminaron: si hace falta
        // programar otra instancia, va acá y no en el crontab.
        // Las demás instancias corren este mismo scheduler pero tienen
        // MAIL_MAILER=log y sin credenciales, así que no envían nada.
        // 2026-08-26: la empresa del brief ahora es configurable por instancia
        // (MORNING_REPORT_COMPANY en el .env; boticalima2 usa 1). Default 6 =
        // comportamiento histórico del prod viejo. env() aquí es seguro porque
        // estas instancias NUNCA usan config:cache (ver entrypoint.sh).
        $schedule->command('report:morning --company=' . (int) env('MORNING_REPORT_COMPANY', 6))->dailyAt('07:15')->timezone('America/Lima')->withoutOverlapping()->runInBackground();

        // Reportes con HORA configurada por el dueño (Reporte → «enviar a las HH:MM»).
        // Corre cada minuto y despacha solo a las empresas cuya hora coincide.
        $schedule->command('report:programados')->everyMinute()->timezone('America/Lima')->withoutOverlapping();
        // SIN runInBackground: corre cada minuto en las nueve instancias y
        // lanzarla aparte obligaba a arrancar el framework tres veces por
        // minuto (schedule:run, el comando y schedule:finish) en vez de una.
        // Se ejecuta dentro del ciclo; withoutOverlapping sigue protegiendola.

        // El MISMO resumen por WhatsApp, quince minutos después. Va en su
        // propia ejecución y no dentro de la anterior a propósito: si
        // compartieran una, un fallo de WhatsApp podría llevarse por delante el
        // correo que hoy funciona. Solo sale en las empresas que encendieron el
        // interruptor (whatsapp.c{id}.enabled), así que en las demás no hace
        // nada aunque el comando corra.
        $schedule->command('report:morning --via=whatsapp --company=' . (int) env('MORNING_REPORT_COMPANY', 6))->dailyAt('07:30')->timezone('America/Lima')->withoutOverlapping()->runInBackground();

        // Avisos por WhatsApp. Tres cadencias porque no todo urge igual:
        // lo 'continuo' (fraude, rechazo de SUNAT, sesión caída) cada 10
        // minutos, y lo 'diario' (vencimientos, quiebres, cuentas por pagar)
        // una vez, a una hora en que la botica ya abrió.
        //
        // withoutOverlapping es imprescindible aquí: drenar la cola incluye
        // pausas de hasta 30 segundos por mensaje, así que una pasada puede
        // durar más que el intervalo y solaparse consigo misma.
        // Quién procesa WhatsApp (PHP o el pod Go) lo decide la PANTALLA
        // (`whatsapp.despachador_go`, PUT /avisos/procesador) y el reparto es
        // por instancia: ver App\Support\Avisos\Procesador. Aquí sólo se
        // evita lanzar el proceso cuando TODAS las empresas son del pod; el
        // comando se aparta empresa por empresa de las que procesa Go. Si el
        // pod deja de latir, PHP retoma solo en tres minutos: nunca los dos,
        // nunca ninguno.
        $avisosEnPhp = function () {
            try {
                return \App\Support\Avisos\Procesador::phpTieneTrabajo();
            } catch (\Throwable $e) {
                return true;
            }
        };
        // La purga de adjuntos v2 la hace el pod cuando procesa; si no, PHP.
        // Es idempotente, así que un solape no rompe nada, pero no se duplica.
        $purgaEnPhp = function () {
            try {
                return ! \App\Support\Avisos\Procesador::goActivo();
            } catch (\Throwable $e) {
                return true;
            }
        };
        $schedule->command('avisos:despachar --frecuencia=continuo')->everyTenMinutes()->when($avisosEnPhp)->timezone('America/Lima')->withoutOverlapping()->runInBackground();
        $schedule->command('avisos:despachar --frecuencia=diario')->dailyAt('08:00')->when($avisosEnPhp)->timezone('America/Lima')->withoutOverlapping()->runInBackground();

        // Avisos v2: retención de adjuntos. Solo toca empresas con la app
        // activa; sin ella no hay nada que purgar y termina al instante.
        $schedule->call(fn () => \App\Support\Avisos\V2::purgarAdjuntos())
            ->name('avisos-v2-purgar-adjuntos')->when($purgaEnPhp)->dailyAt('03:40')->timezone('America/Lima')->withoutOverlapping();

        // El resumen del mediodía va en su PROPIA cadencia y no colgado del
        // despacho diario: a las 8:00 la jornada no ha empezado y el resumen
        // no tendría nada que resumir. Media hora antes de la que el gerente
        // sale a almorzar es cuando todavía se puede reaccionar.
        //
        // La zona horaria es explícita —el servidor está en UTC— y no
        // decorativa: sin ella el mensaje saldría a las 07:30 de Lima y
        // chocaría con el matutino.
        $schedule->command('avisos:despachar --frecuencia=mediodia')->dailyAt('12:30')->when($avisosEnPhp)->timezone('America/Lima')->withoutOverlapping()->runInBackground();
        // 12:00 en punto: resumen de comprobantes que no llegaron a SUNAT. Va
        // ANTES del resumen del mediodía a propósito — es trabajo por hacer,
        // no información: cuanto antes se reintente, menos días sin declarar.
        $schedule->command('avisos:despachar --frecuencia=diario_12')->dailyAt('12:00')->when($avisosEnPhp)->timezone('America/Lima')->withoutOverlapping()->runInBackground();

        // DOS CORTES AL DÍA, 1 p. m. y 6 p. m.: los retiros sanitarios de
        // DIGEMID.
        //
        // No van en tiempo real por cómo llegan de verdad. Los retiros no se
        // ingestan de uno en uno: el userscript pagina la grilla entera y
        // publica lote tras lote —el 2026-08-25 entraron 145 en cuatro
        // minutos, 59 en el mismo minuto—, así que avisar al vuelo mandaría
        // una ráfaga de mensajes consecutivos, que es el patrón por el que
        // WhatsApp restringe un número. Agrupar y cortar dos veces resuelve
        // las dos cosas: un solo mensaje y ninguna ráfaga.
        //
        // Las 13:00 y no las 12:30 para no llegar junto al resumen del
        // mediodía: dos mensajes a la vez se leen como uno solo.
        // Alertas de DIGEMID: el servicio propio las descarga y este comando
        // las pasa al catálogo. Cada 4 horas y no cada hora porque DIGEMID
        // publica a rachas de una o dos semanas: más frecuencia solo suma
        // consultas para no encontrar nada.
        //
        // Antes de esto, el último tramo dependía de que alguien abriera la
        // pantalla y pulsara «Sincronizar».
        $schedule->command('digemid:importar')
            ->cron('7 */4 * * *')
            ->timezone('America/Lima')
            ->withoutOverlapping()
            ->runInBackground();

        $schedule->command('avisos:despachar --frecuencia=cortes')->dailyAt('13:00')->when($avisosEnPhp)->timezone('America/Lima')->withoutOverlapping()->runInBackground();
        $schedule->command('avisos:despachar --frecuencia=cortes')->dailyAt('18:00')->when($avisosEnPhp)->timezone('America/Lima')->withoutOverlapping()->runInBackground();

        // Alertas antifraude. Los 5 minutos NO son casuales: coinciden con
        // FraudWatch::DIGEST_MINUTES, así que la periodicidad del cron ES la
        // ventana de agrupación — todo lo ocurrido en ese lapso sale en UN
        // correo y no en uno por hecho. El comando solo toca empresas que
        // encendieron el módulo (clave fraud.c{id}.enabled), de modo que en
        // instancias donde nadie lo activó no lee ninguna tabla pesada.
        $schedule->command('fraud:scan')->everyFiveMinutes()->withoutOverlapping()->runInBackground();

        // Aviso de cuentas por pagar próximas a vencer (versión completa). UNA
        // vez al día, 7:45 a.m. Perú — justo antes de abrir, y antes del brief
        // de las 7:15 no: el dueño lee primero cuánto vendió y después cuánto
        // debe. Correrlo más seguido no adelantaría nada (los vencimientos son
        // diarios, no horarios) y solo multiplicaría el ruido.
        //
        // NO habilita nada por sí solo: el comando escanea únicamente las
        // empresas con payables.c{id}.enabled = 1 en system_settings, y en las
        // instancias donde el programa [scheduler] de supervisord está detenido
        // a propósito (demos y prod congelado) esta línea ni siquiera corre.
        $schedule->command('payables:alert')->dailyAt('07:45')->timezone('America/Lima')->withoutOverlapping()->runInBackground();

        // Perfiles de compra: la clasificación de productos con Gemini y el
        // recálculo de perfiles, UNA vez por noche y por consola. Antes corría
        // dentro de la petición del POS (anonymous-match): con Gemini en
        // timeout, 3 intentos de 25 s encadenados, p99 de 39,5 s y hasta 5 de
        // los 6 workers de php-fpm ocupados en plena venta (22–26-09-2026).
        // Ahora las peticiones solo leen lo guardado; si Gemini falla, el
        // comando guarda el motivo y no insiste hasta la noche siguiente.
        //
        // 04:40 Lima y no antes: a las 02:00 corre el respaldo nocturno del
        // host (pg_dump + subida a R2 y Drive) y a las 03:30–04:10 la matriz
        // QA, la retención de la bitácora y la conciliación de stock; en 2 GiB
        // de RAM no conviene apilarlos. A las 04:40 ya terminaron y aún quedan
        // dos horas y media hasta el brief de las 07:15 y la apertura.
        //
        // El `when` se evalúa solo cuando toca (no cada minuto) y evita lanzar
        // el proceso en las instancias sin la app instalada.
        $schedule->command('perfiles:clasificar-productos')->dailyAt('04:40')->timezone('America/Lima')
            ->when(function () { return (bool) \App\Console\Commands\PerfilesClasificarProductos::empresasConApp(); })
            ->withoutOverlapping()->runInBackground();

        // Aprendizaje del bot (Bot\Aprendizaje): de noche, hora de Lima, fuera de la venta. Solo en empresas con el bot encendido que
        // encendieron «Aprendizaje (Gemini)» (ia.aprendizaje, apagado por defecto); con tope de llamadas a Gemini por corrida y por día.
        $schedule->command('bot:aprender')->dailyAt('03:20')->timezone('America/Lima')->withoutOverlapping()->runInBackground();

        // Bot de ventas de Imports King: al terminar la pausa semanal (sábado 18:00 Lima)
        // el dueño recibe quién escribió y qué órdenes esperan. Solo sale con el bot
        // encendido y la derivación avisando (lo decide el propio comando).
        $schedule->command('bot-ik:resumen-pausa')->weeklyOn(6, '18:00')->timezone('America/Lima')->withoutOverlapping()->runInBackground();
    }
    protected function commands() { $this->load(__DIR__.'/Commands'); require base_path('routes/console.php'); }
}
