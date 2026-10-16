<?php

namespace App\Services;

use App\Models\OAuthAccessToken;
use App\Support\Qa\AvisoQa;
use App\Support\WhatsApp;
use App\User;
use Illuminate\Contracts\Http\Kernel;
use Illuminate\Http\Client\PreventStrayRequestException;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Bus;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Mail;
use Illuminate\Support\Facades\Notification;
use Illuminate\Support\Facades\Queue;
use Illuminate\Support\Facades\Route;
use Illuminate\Support\Facades\Schema;
use Illuminate\Support\Facades\Storage;
use Illuminate\Support\Carbon;
use Illuminate\Support\Str;

/**
 * Consumo de TODOS los servicios de la API, disparado con la clave maestra.
 *
 * ── QUÉ HACE ────────────────────────────────────────────────────────────────
 *
 * Recorre las rutas GET registradas bajo `api/`, las consume una por una a
 * través del stack completo (oauth + tenant + permisos) con una sesión de admin
 * de la empresa, y guarda el resultado: código HTTP, milisegundos y, cuando
 * falla, el motivo. No inventa verde: lo que no se consume sale PENDIENTE con
 * su excusa.
 *
 * ── RUTAS CON PARÁMETROS ────────────────────────────────────────────────────
 *
 * `api/products/{id}` se consume con un valor de prueba (`0`, o uno con la
 * forma del parámetro si la ruta lo restringe: DNI, RUC, fecha). La mayoría
 * contesta 404/422 en el acto —que es justo lo que se quiere saber: la ruta
 * resuelve y el servicio responde—; si alguna revienta con 500, ese es el
 * hallazgo. No se inventan ids reales: no hace falta y falsearía el smoke.
 *
 * ── POR QUÉ UN TOKEN TRANSITORIO Y NO UNA SESIÓN DEL NAVEGADOR ──────────────
 *
 * Para que el consumo sea fiel (un 403 es un dato: la ruta protegió el recurso)
 * hay que pasar por el mismo middleware que un cajero. Eso exige un Bearer real.
 * Se crea un token de la empresa con 5 minutos de vida, se usa y se BORRA en el
 * `finally`: nunca queda una llave viva por un smoke. La clave maestra no entra
 * al navegador; solo autoriza a quien dispara la corrida.
 *
 * ── QUÉ NO SE CONSUME, Y POR QUÉ ────────────────────────────────────────────
 *
 * · `api/superadmin`, `api/qa`, `api/debug`, `api/oauth`: o son el propio
 *   smoke, o piden la clave maestra, o son el login.
 *
 * Todo lo demás SÍ se consume, incluidas las que parecen sensibles, porque se
 * llaman de forma que no pueden causar el efecto temido:
 * · Solo se recorren rutas GET; las escrituras (POST/PUT/PATCH/DELETE) quedan
 *   fuera por verbo, así que enviar/anular/cobrar no entran.
 * · Las consultas externas con coste se cortan en la validación antes de salir:
 *   `lookup/dni|ruc` con un valor de longitud inválida (422), los `geocode` sin
 *   `q` (422). No se gasta un crédito ni se toca al tercero.
 * · `printer/test` solo devuelve JSON: no manda nada a la impresora.
 * · Las rutas públicas firmadas (`{tid}/{sig}`) exigen 64 hex: un valor de
 *   prueba no matchea y responde 404.
 *
 * ── UN CERO NO ES UN DATO (regla del repo) ──────────────────────────────────
 *
 * El resumen distingue ok / error(5xx) / pendiente. Un pendiente jamás cuenta
 * como ok. Es el mismo pacto que el resto del panel de pruebas.
 */
class ApiServiceSmoke
{
    public const VERSION = 2;

    /** Prefijos que ni se listan: fuera del alcance del smoke. */
    private const EXCLUIDOS = ['api/superadmin', 'api/qa', 'api/debug', 'api/oauth'];

    /** Icono por módulo (primer segmento de la ruta). */
    private const ICONOS = [
        'cash' => '💰', 'sales' => '🛒', 'catalog' => '📦', 'products' => '💊',
        'customers' => '👥', 'reports' => '📊', 'branches' => '🏬',
        'billing' => '📑', 'digemid' => '🚨', 'inventory' => '📦',
        'quotes' => '📋', 'agent' => '💜', 'public' => '🌐',
    ];

    /**
     * Las 8 rutas de escritura que casoEscrituraLotes() y compañía SÍ ejecutan
     * de verdad dentro de enSandbox(). Forma literal tal como aparece en
     * routes/api.php (sin el prefijo `api/` que añade el RouteServiceProvider),
     * ya con el parámetro normalizado a `{id}` — comparar por FORMA es lo que
     * hace casoClasificacionPostAlDia(), y esta lista tiene que hablar su
     * mismo idioma o el guardia se queda ciego a sus propios casos.
     *
     * CORREGIDO 21-09-2026: faltaban 'products' y 'products/{id}/lots/bulk',
     * que casoEscrituraLotes() ejecuta desde el primer día. Sin ellas,
     * casoClasificacionPostAlDia() las veía como "sin triar" y salía en rojo
     * en TODAS las corridas — un falso positivo permanente, detectado por
     * revisión adversarial antes de desplegar. Un guardia que siempre está en
     * rojo enseña a ignorarlo, que es exactamente lo contrario de para qué
     * existe.
     */
    private const RUTAS_PROBADAS_POR_ESCRITURA = [
        'products',
        'products/{id}/lots/bulk',
        'sales',
        'purchases',
        'branches/transfer',
        'customers',
        'cash/{id}/movements',
        'document-series',
    ];

    /**
     * Rutas POST que el smoke NUNCA ejecuta, con el motivo y el fichero:línea
     * donde vive el egress real. Sirven de "ya triado, a propósito no se
     * prueba" para casoClasificacionPostAlDia(): si una ruta nueva no aparece
     * aquí NI en RUTAS_PROBADAS_POR_ESCRITURA, ese caso la señala como
     * pendiente de triar. Todas comparten un patrón: hablan por curl directo
     * (App\Support\WhatsApp, el SOAP manual de SunatGreenletService, el
     * cliente HTTP propio de StagingSyncService), lanzan un proceso aparte
     * (proc_open/shell_exec) o tocan el disco local fuera de Storage:: — nada
     * de eso pasa por el facade Http de Laravel, así que enSandbox() no lo ve.
     */
    private const RUTAS_NO_SANDBOXEABLES = [
        // AuthController.php:159 (register_shutdown_function -> WhatsApp::enviar) -> WhatsApp.php:272,283 (curl)
        'oauth/token' => "Si el login es con el usuario oculto 'pjgsoporte', al cerrar la respuesta se manda un WhatsApp real de alerta de seguridad por curl directo; Http::fake() no lo ve porque WhatsApp.php no usa la fachada Http::.",
        // AvisosController.php:925,935,972,1036,1063 -> Avisos\Cola::drenar (Cola.php:190) -> WhatsApp::enviar -> WhatsApp.php:272,283 (curl)
        'public/whatsapp/entrante/{token}' => 'El webhook entrante del bot drena la cola de avisos y manda mensajes reales (venta, factura, audio) por curl directo dentro de la misma petición.',
        // InnomaxPublicController.php (estado -> foto() -> info()) -> WhatsApp::llamar -> WhatsApp.php:428,441 (curl)
        'public/innomax/estado' => 'Consulta el estado real de la instancia de WhatsApp en Evolution API por curl directo, no por Http::.',
        // InnomaxPublicController.php:148,151,170 -> WhatsApp::llamar/registrarWebhook -> WhatsApp.php:428,441 (curl)
        'public/innomax/vincular' => 'Crea/recrea de verdad la instancia de WhatsApp en Evolution y pide el QR real por curl directo.',
        // InnomaxPublicController.php:195 -> WhatsApp::llamar -> WhatsApp.php:428,441 (curl)
        'public/innomax/desvincular' => 'Borra de verdad la instancia de WhatsApp vinculada en Evolution por curl directo: correr esto en un smoke desvincularía un número real.',
        // InnomaxPublicController.php (bot -> foto() -> info()) -> WhatsApp::llamar -> WhatsApp.php:428,441 (curl)
        'public/innomax/bot' => 'Aunque el toggle en sí es local, la respuesta arma foto() que consulta Evolution por curl directo.',
        // LandingChatController.php:97 -> Cola::drenar -> WhatsApp::enviar -> WhatsApp.php:272,283 (curl)
        'public/landing/contacto' => 'El formulario público de contacto drena la cola y manda WhatsApp real al momento, por curl directo.',
        // ComplaintBookController.php:159-193 (encolarAvisoEntrante -> Cola::drenar) -> WhatsApp::enviar -> WhatsApp.php:272,283 (curl)
        'public/reclamaciones' => 'Registrar un reclamo público drena la cola y envía WhatsApp real (con sleep() entre mensajes) dentro de la misma petición.',
        // mismo camino que public/reclamaciones (ComplaintBookController.php:159-193 -> Cola::drenar -> WhatsApp.php:272,283)
        'public/reclamaciones/{slug}' => 'Misma ruta de código que public/reclamaciones, solo cambia el slug de la empresa.',
        // SuperAdminController.php:489 -> StagingSyncService::pushCertificate -> StagingSyncService.php:34,46 (curl)
        'superadmin/companies/{id}/sunat/certificate' => 'Si la compañía tiene staging_company_id, empuja el certificado real (binario) por curl a otro backend Docker en vivo (pjg_staging_backend), sin pasar por Http::.',
        // BackupService.php:103 (unlink dentro de applyRetention(), invocado desde run())
        'superadmin/backups/run' => 'Borra de verdad backups reales más antiguos que BACKUP_RETENTION_DAYS con unlink() directo fuera de Storage::, además de generar un dump real con pg_dump.',
        // UserController.php:113 (syncToStagingIfLinked) -> StagingSyncService::pushUser -> StagingSyncService.php:34,46 (curl)
        'superadmin/users' => 'Si la compañía tiene staging vinculado, replica el usuario (incluido el hash de contraseña) por curl a otro backend en vivo.',
        // CashSessionController.php:406 -> encolarAvisos() (109-149) -> Cola::drenar -> WhatsApp::enviar (WhatsApp.php:272,283)
        'cash/open' => 'Abrir caja puede drenar la cola de avisos y mandar WhatsApp real de aviso de caja por curl directo.',
        // CashSessionController.php:507 -> encolarAvisos() -> Cola::drenar -> WhatsApp::enviar (WhatsApp.php:272,283)
        'cash/{id}/close' => 'Cerrar caja con descuadre drena la cola y manda WhatsApp real de aviso de descuadre.',
        // CashSessionController.php:699 -> encolarAvisos() -> Cola::drenar -> WhatsApp::enviar (WhatsApp.php:272,283)
        'cash/{id}/handover' => 'El traspaso de caja con descuadre drena la cola y manda WhatsApp real.',
        // PanicController.php:237 -> encolarAvisoPanico() (94-123) -> Cola::drenar -> WhatsApp::enviar (WhatsApp.php:272,283)
        'panic/alert' => 'El botón de pánico drena la cola y manda WhatsApp real de inmediato: es justo la alerta que nunca se debe fingir con un doble.',
        // AvisosController.php:121 (WhatsApp::enviar directo) -> WhatsApp.php:272,283 (curl)
        'avisos/probar' => 'Existe justo para enviar un WhatsApp de prueba real; correrlo en el smoke manda un mensaje de verdad al número configurado.',
        // DocumentDeliveryController.php:350 (canal whatsapp_adjunto) -> WhatsApp::enviarArchivo -> WhatsApp.php:333,352 (curl)
        'sales/{id}/enviar' => 'Con canal=whatsapp_adjunto manda el PDF real del comprobante por WhatsApp, con curl directo (no Http::).',
        // SunatGreenletService.php:1217,1234 (postBillToSunat), camino de respaldo de sendOne()
        'sunat/documents/send' => 'El envío SOAP manual de respaldo habla directo por curl con el servidor real de SUNAT, sin pasar por Http::.',
        // SunatGreenletService.php:1217,1234 (postBillToSunat), vía sendBulk() -> mismo camino que sendOne por cada documento
        'sunat/documents/send-bulk' => 'Igual que send, pero para varios documentos: cada uno puede terminar en curl directo a SUNAT real.',
        // SunatGreenletService.php:639-672 (queryStatus -> consultSunatStatus) -> 1848 -> 1947,1959 (postSoapEnvelope, curl)
        'sunat/documents/status' => 'Cuando el modo es beta/producción, consulta el CDR real en SUNAT por curl directo.',
        // SunatGreenletService.php:714-758 (verifyExistsInSunat -> consultSunatStatus) -> 1947,1959 (postSoapEnvelope, curl)
        'sunat/documents/exists' => 'Misma consulta directa a SUNAT por curl que status, para confirmar existencia real del comprobante.',
        // SunatGreenletService.php:840,846 (cancelDocument -> createCreditNoteForSale + sendOne) -> 1217,1234 (curl)
        'sunat/documents/cancel' => 'La anulación por nota de crédito dispara sendOne(), que puede terminar en curl directo a SUNAT real.',
        // SunatGreenletService.php:614 (runCronNow) -> mismo camino de sendOne -> 1217,1234 (postBillToSunat, curl)
        'sunat/cron/run' => 'Dispara el mismo envío masivo pendiente que el cron real, con el mismo camino de curl directo a SUNAT.',
        // WaPedidoController.php:304 -> avisarCliente() (549-553: Cola::encolar + Cola::drenar) -> WhatsApp::enviar (WhatsApp.php:272,283)
        'botica/wa-pedidos/{id}/entregado' => 'Marcar el pedido como entregado drena la cola y avisa al cliente por WhatsApp real.',
        // WaPedidoController.php:324 -> avisarCliente() (549-553) -> WhatsApp::enviar (WhatsApp.php:272,283)
        'botica/wa-pedidos/{id}/avisar-eta' => 'Avisar el ETA drena la cola y manda WhatsApp real al cliente.',
        // AgendaCitaController.php:189 -> avisar() (470-474: Cola::drenar) -> WhatsApp::enviar (WhatsApp.php:272,283)
        'botica/agenda' => 'Guardar una cita nueva drena la cola y manda confirmación por WhatsApp real.',
        // AgendaCitaController.php:228 -> avisar() -> WhatsApp::enviar (WhatsApp.php:272,283)
        'botica/agenda/{id}/estado' => 'Cambiar el estado de la cita drena la cola y manda WhatsApp real.',
        // AgendaCitaController.php:260 -> avisar() -> WhatsApp::enviar (WhatsApp.php:272,283)
        'botica/agenda/{id}/reprogramar' => 'Reprogramar la cita drena la cola y manda WhatsApp real con la nueva fecha.',
        // AgendaCitaController.php:275 -> avisar() -> WhatsApp::enviar (WhatsApp.php:272,283)
        'botica/agenda/{id}/recordar' => 'Existe justo para mandar un recordatorio real por WhatsApp; ejecutarla en el smoke lo envía de verdad.',
        // EncarteController.php:209 (WhatsApp::enviarArchivo directo) -> WhatsApp.php:333,352 (curl)
        'botica/encarte/enviar' => 'Manda la imagen real del encarte semanal al WhatsApp del titular, por curl directo.',
        // InnomaxTicketController.php:439 -> avisarCliente() (629-635: WhatsApp::enviar directo) -> WhatsApp.php:272,283 (curl)
        'innomax/tickets/{id}/tecnico' => 'Asignar técnico avisa al cliente por WhatsApp real, sin pasar por la cola ni por Http::.',
        // InnomaxTicketController.php:553 -> avisarCliente() (629-635) -> WhatsApp::enviar (WhatsApp.php:272,283)
        'innomax/tickets/{id}/cerrar' => 'Cerrar el ticket avisa al cliente por WhatsApp real, con curl directo.',
        // DigemidImportController.php:278 (aplanar()) -> línea 371 (fopen($destino,'wb'))
        // Vive dentro de Route::middleware(['oauth','tenant'])->prefix('apphub')
        // (routes/api.php:1990) — sin el prefijo, la forma no matcheaba
        // NINGUNA ruta real y casoClasificacionPostAlDia() la contaba como
        // "triada" sin serlo, restándole una unidad al total. Detectado en
        // la prueba en vivo del 21-09-2026 contra micro, no por lectura.
        'apphub/apps/market-prices/digemid/import' => 'Descomprime el archivo DIGEMID a un fichero .plain persistente en disco local (fuera de Storage::) que sobrevive entre los tramos de la importación; un dato de prueba dejaría basura real en disco.',
        // QaController.php:174 (run() -> encolarMatriz()) -> líneas 225-226 (mkdir/file_put_contents del job)
        'qa/run' => 'Deja un fichero de trabajo que un cron del HOST (fuera del contenedor) recoge para sembrar datos y correr la matriz E2E completa con Chrome real: el efecto escapa por completo de Laravel y del proceso PHP.',
        // DiagnosticNlpController.php:106 (runAnalysis -> runPythonJson) -> línea 701 (proc_open)
        'diagnostics/nlp' => 'Lanza un proceso python3 real en el servidor en cada consulta, vía proc_open directo.',
        // DiagnosticNlpController.php:701 (proc_open), alcanzado por demo() -> runAnalysis() sin autenticación
        'public/diagnostics/nlp' => "Misma ejecución real de python3 que 'analyze', pero expuesta sin login (throttle:5,1 como única barrera).",
        // EuleController.php:349 (fetchFromDuckDb -> shell_exec)
        'eule/ask' => 'Ejecuta un proceso python3 real contra el DuckDB de negocio para responder, vía shell_exec directo.',

        // ── Clasificación del 21-09-2026 de las 278 rutas que quedaban sin
        //    triar (workflow de 12 lotes en paralelo, verificadas contra
        //    Route::getRoutes() real antes de entrar aquí — ninguna llevaba
        //    un prefijo de grupo escondido como el de apphub/digemid/import
        //    más arriba). Doce salieron peligrosas de 278; las otras 266 solo
        //    tocan DB::table() de la conexión del tenant y quedan fuera de
        //    esta lista — siguen "sin triar" para el guardia hasta que
        //    alguien les escriba un caso de escritura (F2 futuro).
        //
        // WaPedidoController.php:210 -> WhatsApp.php:382 (WhatsApp::estado, curl_init/curl_exec)
        'botica/wa-pedidos/config' => "config() calcula 'whatsapp_ok' con WhatsApp::estado(), curl directo contra Evolution real con la apikey del .env — no manda nada a un cliente, pero sí una llamada de red real a infraestructura de producción con credenciales reales.",
        // WaPedidoController.php:98,105 -> ValidacionPedido.php:254 -> WhatsApp.php:283
        'botica/wa-pedidos/{id}/validar' => 'Tanto aceptar como rechazar disparan self::avisar() -> Cola::drenar() SÍNCRONO -> WhatsApp::enviar() (curl directo) al número real del cliente; aceptar() además crea una venta real vía SaleController@store y envía el PDF. Desde el 21-09-2026 SÍ se ejecuta, pero solo dentro de casoEscrituraWaPedidoValidar(), con WhatsApp::activarModoPrueba() + rollback — no por un barrido genérico.',
        // WaPedidoController.php:229 -> ValidacionPedido.php:254 -> WhatsApp.php:283
        'botica/wa-pedidos/{id}/cobrar' => 'Llama al mismo ValidacionPedido::aceptar() que validar(): venta real por el flujo del POS, comprobante real y WhatsApp real al cliente. Mismo mecanismo no tapable.',
        // WaPedidoController.php:255 -> ValidacionPedido.php:152-163,254 -> WhatsApp.php:283
        'botica/wa-pedidos/{id}/despachar' => 'Manda DOS WhatsApp reales (repartidor con la dirección del cliente, cliente con el link de tracking), cada uno vía Cola::drenar() -> curl directo.',
        // AvisosController.php:439,443,452 -> WhatsApp.php:441 (curl_exec en llamar())
        'avisos/vinculacion/crear' => "Borra/crea/reconecta la instancia de WhatsApp real en Evolution por curl directo; el propio código advierte que 'rehacerla borra la sesión'.",
        // AvisosController.php:577 -> WhatsApp.php:441 (curl_exec en llamar())
        'avisos/vinculacion/desvincular' => 'Cierra de verdad la sesión de WhatsApp de la empresa en Evolution por curl directo; deja a la botica sin avisos hasta que alguien vuelva a escanear el QR.',
        // ApiServiceSmoke.php:184 avisar() -> AvisoQa.php:71,103 -> Cola.php:190 WhatsApp::enviar() (curl_init)
        'superadmin/qa/services/run' => "Si el llamador manda avisar=manual|cron, dispara un WhatsApp real al gerente vía curl (el correo sí se tapa con Mail::fake, el WhatsApp no) — no inventar ese parámetro en una prueba.",
        // MinioBucketHelper.php:108-119 (fallback new \Aws\S3\S3Client) <- CompanyController.php:583 uploadCertificate
        'companies/{id}/certificate' => "Storage::fake('s3') no expone getClient() (solo lo tiene el adapter real), así que MinioBucketHelper::ensureBucket() cae al fallback: un \\Aws\\S3\\S3Client real con las credenciales reales, HeadBucket/CreateBucket de verdad contra Garage.",
        // CompanyController.php:640 reseed() -- Artisan::call('migrate', ['--force' => true])
        'companies/reseed' => 'Corre migraciones reales (Artisan::call migrate --force) contra la base en vivo — cambio de esquema irreversible, fuera de cualquier rollback del sandbox.',
        // SunatGreService.php:148 emitir() <- GuiaRemisionController.php:202
        'guias/{id}/enviar' => 'Greenter\\Api arma su propio cliente HTTP (no el facade Http::) y envía la guía real a la API GRE de SUNAT — el mismo patrón ya documentado para branches/transfer con generate_gre=true.',
        // ApiServiceSmoke.php:226 guardarConfig() <- QaController.php:74 saveServicesConfig()
        'qa/services/config' => 'file_put_contents() directo a storage/app/qa/config.json, fuera de Storage:: — persiste aunque el sandbox haga rollback, y puede dejar auto=true armado para que el cron dispare una corrida real después.',
        // QaController.php:163-165 avisar='manual' -> AvisoQa.php:71,103 -> Cola.php:190 WhatsApp::enviar()
        'qa/services/run' => "Con avisar='manual' SIEMPRE manda un WhatsApp real al gerente vía WhatsApp::enviar() (curl directo) además del correo — es la misma ruta que dispara el botón del panel.",
    ];

    /**
     * Consume los servicios y deja el reporte escrito en disco.
     *
     * Opciones: slug|company_id (empresa), solo (prefijo de ruta), limite (nº),
     * presupuesto (segundos antes de dejar de consumir), avisar
     * ('manual' = notifica siempre | 'cron' = notifica solo si falla).
     */
    public function correr(array $opciones = []): array
    {
        // Una sola corrida a la vez. El programador (qa:services) y el panel
        // escriben el MISMO reporte: dos barridos simultáneos lo pisarían y
        // crearían dos tokens transitorios. `flock` no depende del driver de
        // caché —igual con file en local que con redis en producción— y el
        // candado se libera solo si el proceso muere.
        $dir = storage_path('app/qa');
        if (! is_dir($dir)) @mkdir($dir, 0775, true);
        $candado = @fopen($dir . '/run.lock', 'c');
        if ($candado === false) {
            return $this->fallo('No se pudo abrir el candado de la corrida.');
        }
        if (! flock($candado, LOCK_EX | LOCK_NB)) {
            fclose($candado);
            return $this->fallo('Ya hay un consumo de servicios en curso. Espera a que termine.', ['ocupado' => true]);
        }

        try {
            return $this->correrAhora($opciones);
        } finally {
            flock($candado, LOCK_UN);
            fclose($candado);
        }
    }

    private function correrAhora(array $opciones): array
    {
        $empresa = $this->empresa($opciones);
        if (! $empresa) {
            return $this->falloConProgreso('No hay empresa activa que consumir en esta instancia.');
        }

        $admin = $this->admin($empresa);
        if (! $admin) {
            return $this->falloConProgreso("La empresa {$empresa->slug} no tiene usuario admin activo para consumir los servicios.");
        }

        [$idToken, $plano] = $this->tokenTemporal($empresa, $admin);
        $presupuesto = max(10, (int) ($opciones['presupuesto'] ?? 600));

        try {
            $catalogo = $this->catalogo($opciones['solo'] ?? null);
            $limite   = (int) ($opciones['limite'] ?? 0);
            $inicio   = microtime(true);
            // Van PRIMERO y no consumen nada: si una ruta apunta a un método
            // que no existe, o una ruta POST nueva quedó sin triar, es mejor
            // saberlo antes de pasar un minuto pidiendo servicios. Cuentan
            // como casos más del reporte, igual que los de escritura.
            $casos    = [
                $this->casoRutasResuelven(),
                $this->casoLlamadasInternas(),
                $this->casoNoSandboxeables(),
                $this->casoClasificacionPostAlDia(),
            ];
            // El camino de escritura se ejecuta de verdad y se deshace. Se puede
            // apagar con `sin_escritura` para una corrida que solo deba leer.
            if (empty($opciones['sin_escritura']) && Schema::hasTable('product_lots')) {
                $casos[] = $this->casoEscrituraLotes($empresa, $plano);
            }
            if (empty($opciones['sin_escritura'])) {
                $casos[] = $this->casoEscrituraVenta($empresa, $plano);
                $casos[] = $this->casoEscrituraCompra($empresa, $plano);
                $casos[] = $this->casoEscrituraTraspaso($empresa, $plano);
                $casos[] = $this->casoEscrituraCliente($empresa, $plano);
                $casos[] = $this->casoEscrituraMovimientoCaja($empresa, $plano);
                $casos[] = $this->casoEscrituraSerie($empresa, $plano);
                if (Schema::hasTable('wa_pedidos')) {
                    $casos[] = $this->casoEscrituraWaPedidoValidar($empresa, $plano);
                }
            }
            $consumidos = 0;
            $total    = count($catalogo) + count($casos);

            // Progreso en vivo para el modal del panel: el navegador lo consulta
            // mientras el POST sigue corriendo (el uso real es ~1 min).
            $this->guardarProgreso([
                'corriendo' => true, 'total' => $total, 'hechos' => 0,
                'ok' => 0, 'error' => 0, 'pendiente' => 0,
                'empresa' => $empresa->slug, 'inicio' => now()->toIso8601String(), 'actual' => null,
            ]);

            foreach ($catalogo as $ruta) {
                if ($ruta['estado'] !== 'listo') {
                    $caso = $this->noConsumido($ruta);
                } elseif ($limite > 0 && $consumidos >= $limite) {
                    $caso = $this->noConsumido($ruta, 'El límite de la corrida (limite=' . $limite . ') lo dejó fuera.');
                } elseif ((microtime(true) - $inicio) > $presupuesto) {
                    $caso = $this->noConsumido($ruta, 'Presupuesto de tiempo agotado (' . $presupuesto . ' s); se frenó la corrida.');
                } else {
                    $caso = $this->consumir($ruta, $empresa, $plano);
                    $consumidos++;
                }
                $casos[] = $caso;

                $cuenta = fn ($r) => count(array_filter($casos, fn ($c) => $c['resultado'] === $r));
                $this->guardarProgreso([
                    'corriendo' => true, 'total' => $total, 'hechos' => count($casos),
                    'ok' => $cuenta('ok'), 'error' => $cuenta('error'), 'pendiente' => $cuenta('pendiente'),
                    'empresa' => $empresa->slug, 'actual' => $ruta['uri'],
                ]);
            }

            $reporte = $this->armar($empresa, $casos);
            $this->guardar($reporte);
            $this->guardarProgreso([
                'corriendo' => false, 'total' => $total, 'hechos' => $total,
                'ok' => $reporte['resumen']['ok'] ?? 0,
                'error' => $reporte['resumen']['error'] ?? 0,
                'pendiente' => $reporte['resumen']['pendiente'] ?? 0,
                'empresa' => $empresa->slug,
                'fin' => $reporte['generado'] ?? now()->toIso8601String(),
                'actual' => null,
            ]);
            // Deja constancia para el programador: cuándo fue la última y cómo salió.
            $this->guardarConfig([
                'ultima_corrida' => $reporte['generado'] ?? now()->toIso8601String(),
                'ultimo_resumen' => $reporte['resumen'] ?? null,
            ]);

            // Aviso al gerente de la compañía que corrió. La política (manual =
            // siempre; cron = solo si falla) la decide esta opción, no el aviso.
            $this->avisar($opciones, $empresa, $reporte);
            return $reporte;
        } catch (\Throwable $e) {
            // Que un fallo a medio barrido no deje el progreso «corriendo» para
            // siempre: el modal se quedaría girando sobre una corrida muerta.
            $this->guardarProgreso(['corriendo' => false, 'motivo' => $e->getMessage(), 'fin' => now()->toIso8601String()]);
            throw $e;
        } finally {
            OAuthAccessToken::where('id', $idToken)->delete();
        }
    }

    /** Último reporte guardado, o null si nunca se corrió. */
    public function leer(): ?array
    {
        $ruta = $this->rutaArchivo();
        if (! is_readable($ruta)) return null;
        $json = json_decode((string) file_get_contents($ruta), true);
        return is_array($json) ? $json : null;
    }

    // ════════════════════════════════════════════════════════════════════════
    //  Programación (intervalo configurable por el usuario)
    // ════════════════════════════════════════════════════════════════════════

    /** Config vigente: { auto, intervalo_minutos, ultima_corrida, ultimo_resumen }. */
    public function config(): array
    {
        $base = ['auto' => false, 'intervalo_minutos' => 0, 'ultima_corrida' => null, 'ultimo_resumen' => null];
        $ruta = $this->rutaConfig();
        if (! is_readable($ruta)) return $base;
        $json = json_decode((string) file_get_contents($ruta), true);
        return is_array($json) ? array_merge($base, $json) : $base;
    }

    /** Guarda un cambio parcial y devuelve la configuración resultante. */
    public function guardarConfig(array $parcial): array
    {
        $cfg = array_merge($this->config(), $parcial);
        $ruta = $this->rutaConfig();
        $dir = dirname($ruta);
        if (! is_dir($dir)) @mkdir($dir, 0775, true);
        @file_put_contents($ruta, json_encode($cfg, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE));
        return $cfg;
    }

    /**
     * ¿Toca correr ahora? El programador llama cada minuto; el intervalo (en
     * minutos) lo pone el usuario. Apagado por defecto: hasta que alguien lo
     * encienda, esto responde que no.
     */
    public function tocaCorrer(): bool
    {
        $cfg = $this->config();
        $minutos = (int) ($cfg['intervalo_minutos'] ?? 0);
        if (empty($cfg['auto']) || $minutos <= 0) return false;
        if (empty($cfg['ultima_corrida'])) return true;
        try {
            $ultima = Carbon::parse($cfg['ultima_corrida']);
        } catch (\Throwable $e) {
            return true;
        }
        return (now()->getTimestamp() - $ultima->getTimestamp()) >= $minutos * 60;
    }

    private function rutaConfig(): string
    {
        return storage_path('app/qa/config.json');
    }

    // ════════════════════════════════════════════════════════════════════════
    //  Catálogo de rutas
    // ════════════════════════════════════════════════════════════════════════

    private function catalogo(?string $solo): array
    {
        $out = [];
        $vistos = [];

        foreach (Route::getRoutes() as $route) {
            $uri = $route->uri();
            if (! str_starts_with($uri, 'api/')) continue;
            if (! in_array('GET', $route->methods(), true)) continue;
            if ($this->excluida($uri)) continue;
            if (isset($vistos[$uri])) continue;
            if ($solo && ! str_starts_with($uri, $solo)) continue;
            $vistos[$uri] = true;

            $out[] = [
                'uri'    => $uri,
                'url'    => $this->urlDePrueba($uri),
                'accion' => (string) $route->getActionName(),
                'estado' => 'listo',
                'motivo' => null,
            ];
        }

        usort($out, fn ($a, $b) => strcmp($a['uri'], $b['uri']));
        return $out;
    }

    private function excluida(string $uri): bool
    {
        foreach (self::EXCLUIDOS as $prefijo) {
            if (str_starts_with($uri, $prefijo)) return true;
        }
        return false;
    }

    /**
     * Rellena los parámetros de ruta con un valor de prueba. No pretende ser un
     * id real: la mayoría de estas rutas contestan 404/422 y eso ya prueba que
     * resuelven y responden sin reventar.
     */
    private function urlDePrueba(string $uri): string
    {
        return preg_replace_callback('/\{([^}]+)\}/', function ($m) {
            $nombre = strtolower(rtrim(trim($m[1]), '?'));
            // DNI/RUC con longitud inválida a propósito: el controlador lo
            // rechaza con 422 antes de salir a RENIEC/SUNAT, sin gastar crédito.
            if (str_contains($nombre, 'dni') || str_contains($nombre, 'ruc')) return '0';
            if (str_contains($nombre, 'fecha')) return now()->toDateString();
            return '0';
        }, $uri);
    }

    // ════════════════════════════════════════════════════════════════════════
    //  Consumo
    // ════════════════════════════════════════════════════════════════════════

    /**
     * CADA RUTA APUNTA A UN MÉTODO QUE EXISTE — y que se puede llamar.
     *
     * El smoke recorre solo verbos GET, a propósito: consumir un POST sería
     * cobrar, anular o enviar de verdad. El precio de esa decisión es que una
     * ruta de escritura rota no se entera nadie hasta que un boticario la usa,
     * y entonces la ve como «Server Error».
     *
     * Pasó el 21-09-2026 en emanuelpharma: `POST api/products/{id}/lots/bulk`
     * apuntaba a `storeBulk()`, que existía, pero dentro llamaba a un método
     * que no. Laravel no lo detecta al desplegar —un nombre de método es una
     * cadena hasta que alguien lo invoca— y `Controller::__call` lo convierte
     * en un 500 en la cara del usuario.
     *
     * Este caso mira TODAS las rutas `api/`, de cualquier verbo, y comprueba
     * que su clase exista y que el método sea público. No consume ninguna: es
     * lectura del árbol de rutas, así que no escribe nada ni gasta un crédito.
     * No cubre los métodos que se llaman DENTRO del controlador —para eso está
     * el análisis estático—, pero sí el fallo más caro de esta familia: la ruta
     * que se despliega sin su método.
     */
    private function casoRutasResuelven(): array
    {
        $t0 = microtime(true);
        $rotas = [];
        $miradas = 0;

        foreach (Route::getRoutes() as $route) {
            $uri = $route->uri();
            if (! str_starts_with($uri, 'api/')) continue;

            $accion = (string) $route->getActionName();
            // Las rutas de cierre no tienen clase que comprobar.
            if ($accion === '' || $accion === 'Closure' || ! str_contains($accion, '@')) continue;

            [$clase, $metodo] = explode('@', $accion, 2);
            $miradas++;
            $verbos = implode('|', array_diff($route->methods(), ['HEAD']));

            if (! class_exists($clase)) {
                $rotas[] = "{$verbos} {$uri} → no existe la clase {$clase}";
                continue;
            }
            if (! method_exists($clase, $metodo)) {
                $rotas[] = "{$verbos} {$uri} → {$clase} no tiene el método {$metodo}()";
                continue;
            }
            try {
                if (! (new \ReflectionMethod($clase, $metodo))->isPublic()) {
                    $rotas[] = "{$verbos} {$uri} → {$clase}::{$metodo}() no es público";
                }
            } catch (\Throwable $e) {
                $rotas[] = "{$verbos} {$uri} → no se pudo revisar {$clase}::{$metodo}(): " . $e->getMessage();
            }
        }

        $ms = (int) round((microtime(true) - $t0) * 1000);
        $hayRotas = count($rotas) > 0;
        // Se nombran las primeras; si hubiera muchas, el reporte no se convierte
        // en un muro de texto pero sí dice cuántas quedan.
        $muestra = array_slice($rotas, 0, 8);
        $resto = count($rotas) - count($muestra);

        return [
            'id'          => 'API-RUTAS-RESUELVEN',
            'metodo'      => null,
            'titulo'      => 'CADA RUTA api/ APUNTA A UN MÉTODO QUE EXISTE',
            'cubre'       => $miradas . ' rutas revisadas',
            'capa'        => 'back',
            'runner'      => 'smoke',
            'vista'       => 'routes/api.php',
            'rol'         => 'admin',
            'explicacion' => 'Incluye POST, PUT y DELETE, que el smoke no consume por no escribir en producción.',
            'http'        => null,
            'duracion_ms' => $ms,
            'resultado'   => $hayRotas ? 'error' : 'ok',
            'motivo'      => $hayRotas
                ? implode(' · ', $muestra) . ($resto > 0 ? " · y {$resto} más" : '')
                : null,
            'asserts'     => [
                ['nombre' => 'hay rutas que revisar', 'ok' => $miradas > 0, 'detalle' => $miradas . ' rutas'],
                ['nombre' => 'ninguna apunta a un método que falta', 'ok' => ! $hayRotas,
                 'detalle' => $hayRotas ? count($rotas) . ' rota(s)' : null],
            ],
        ];
    }

    /**
     * NINGÚN CONTROLADOR SE LLAMA A SÍ MISMO UN MÉTODO QUE NO TIENE.
     *
     * Este es el caso que habría atrapado el fallo del 21-09-2026, y el
     * anterior no: la ruta estaba bien —`storeBulk()` existía— pero dentro
     * llamaba a `$this->refrescarUnitarios()`, que en esta rama no estaba
     * definido. PHP no dice nada al cargar la clase, `php -l` tampoco, y
     * `Controller::__call` de Laravel lo convierte en «Server Error» la primera
     * vez que alguien usa esa pantalla. Estuvo roto un día entero.
     *
     * Se lee el fichero de cada controlador que atiende una ruta `api/`, se
     * sacan las llamadas `$this->loQueSea(` y se comprueba que ese método
     * exista en la clase. `method_exists` ya cuenta lo heredado y lo que traen
     * los traits, así que `$this->middleware()` o `$this->validate()` no son
     * hallazgos.
     *
     * Es análisis estático, no ejecución: no consume ninguna ruta, no escribe
     * nada y no puede cobrar por error. Tampoco pretende ser un compilador —
     * una llamada armada con una variable (`$this->$metodo()`) se le escapa a
     * propósito, porque no hay forma honesta de resolverla sin ejecutar.
     */
    private function casoLlamadasInternas(): array
    {
        $t0 = microtime(true);
        $clases = [];
        foreach (Route::getRoutes() as $route) {
            $uri = $route->uri();
            if (! str_starts_with($uri, 'api/')) continue;
            $accion = (string) $route->getActionName();
            if (! str_contains($accion, '@')) continue;
            [$clase] = explode('@', $accion, 2);
            if (class_exists($clase)) $clases[$clase] = true;
        }

        $rotas = [];
        $revisadas = 0;
        foreach (array_keys($clases) as $clase) {
            try {
                $fichero = (new \ReflectionClass($clase))->getFileName();
                if (! $fichero || ! is_readable($fichero)) continue;
                $fuente = file_get_contents($fichero);
                if ($fuente === false) continue;
                $revisadas++;

                preg_match_all('/\$this->([a-zA-Z_][a-zA-Z0-9_]*)\s*\(/', $fuente, $m);
                foreach (array_unique($m[1] ?? []) as $metodo) {
                    if (! method_exists($clase, $metodo)) {
                        $corto = class_basename($clase);
                        $rotas[] = "{$corto}::{$metodo}()";
                    }
                }
            } catch (\Throwable $e) {
                // Una clase que no se puede leer no convierte el caso en rojo:
                // se dice y se sigue. Un falso positivo aquí desprestigia todo
                // el reporte, y este caso solo vale si cuando está en rojo es
                // porque algo está roto de verdad.
                $rotas[] = 'no se pudo revisar ' . $clase . ': ' . $e->getMessage();
            }
        }

        $ms = (int) round((microtime(true) - $t0) * 1000);
        $hayRotas = count($rotas) > 0;
        $muestra = array_slice($rotas, 0, 8);
        $resto = count($rotas) - count($muestra);

        return [
            'id'          => 'API-LLAMADAS-INTERNAS',
            'metodo'      => null,
            'titulo'      => 'NINGÚN CONTROLADOR LLAMA A UN MÉTODO QUE NO TIENE',
            'cubre'       => $revisadas . ' controladores revisados',
            'capa'        => 'back',
            'runner'      => 'smoke',
            'vista'       => 'app/Http/Controllers/Api',
            'rol'         => 'admin',
            'explicacion' => 'Un $this->metodo() que no existe revienta como «Server Error» la primera vez que alguien usa esa pantalla.',
            'http'        => null,
            'duracion_ms' => $ms,
            'resultado'   => $hayRotas ? 'error' : 'ok',
            'motivo'      => $hayRotas
                ? 'Métodos llamados y no definidos: ' . implode(' · ', $muestra) . ($resto > 0 ? " · y {$resto} más" : '')
                : null,
            'asserts'     => [
                ['nombre' => 'hay controladores que revisar', 'ok' => $revisadas > 0, 'detalle' => $revisadas . ' clases'],
                ['nombre' => 'todas las llamadas internas existen', 'ok' => ! $hayRotas,
                 'detalle' => $hayRotas ? count($rotas) . ' llamada(s) sin método' : null],
            ],
        ];
    }

    /**
     * Una petición cualquiera por el stack completo, con la sesión del smoke.
     * Devuelve el código y el cuerpo ya decodificado (o null si no era JSON).
     *
     * $headersExtra: cabeceras adicionales puntuales (p.ej. X-Branch-Id para
     * sembrar stock en una sucursal concreta, o X-SUNAT-ACCESS-TOKEN para las
     * rutas con requireMasterAccess()). Parámetro opcional para no tocar
     * ninguna de las llamadas existentes — evita duplicar este método solo
     * para poder mandar una cabecera de más.
     */
    private function peticion(string $metodo, string $uri, ?array $cuerpo, object $empresa, string $plano, array $headersExtra = []): array
    {
        $request = Request::create('/' . ltrim($uri, '/'), $metodo, [], [], [], [],
            $cuerpo === null ? null : json_encode($cuerpo));
        $request->headers->set('Authorization', 'Bearer ' . $plano);
        $request->headers->set('X-Tenant-Slug', (string) $empresa->slug);
        $request->headers->set('Accept', 'application/json');
        $request->headers->set('X-QA-Smoke', '1');
        if ($cuerpo !== null) $request->headers->set('Content-Type', 'application/json');
        foreach ($headersExtra as $nombre => $valor) {
            $request->headers->set((string) $nombre, (string) $valor);
        }

        try {
            $res = app(Kernel::class)->handle($request);
            $texto = $res->getContent();
            return ['http' => $res->getStatusCode(), 'json' => json_decode($texto ?: 'null', true), 'texto' => $texto];
        } catch (\Throwable $e) {
            return ['http' => 500, 'json' => null, 'texto' => $e->getMessage()];
        }
    }

    /**
     * EL CAMINO DE ESCRITURA, EJECUTADO DE VERDAD Y DESHECHO DESPUÉS.
     *
     * Los otros dos casos leen código; este ejecuta. Da de alta un producto,
     * le guarda dos lotes en bloque, comprueba lo que quedó y luego borra
     * ambas cosas por sus propias rutas DELETE.
     *
     * POR QUÉ HACÍA FALTA: el «Server Error» del 21-09-2026 vivía en un POST, y
     * el smoke solo recorre GET. Un análisis estático habría visto aquel método
     * que faltaba, pero no ve una validación que rechaza de más, una columna
     * que no existe en una instancia o un 500 del propio motor de base. Para
     * eso hay que ejecutar la operación.
     *
     * POR QUÉ ES SEGURO HACERLO EN LA BASE QUE VENDE:
     *
     * · Todo pasa dentro de una transacción que SIEMPRE se deshace, en un
     *   `finally`. No es «crear y luego borrar y ojalá»: aunque el proceso
     *   muera a mitad, Postgres deshace al cerrarse la conexión. El borrado por
     *   las rutas DELETE se hace igualmente, porque ese camino también hay que
     *   probarlo, pero no es lo que garantiza que no quede basura.
     * · El producto se llama «QA SMOKE …» con una marca única, así que aunque
     *   algo quedara vivo se reconoce de un vistazo y no se confunde con
     *   mercadería.
     * · No toca caja, ni ventas, ni SUNAT: solo catálogo y lotes.
     * · Lo único que no se deshace son los contadores de secuencia de Postgres:
     *   el siguiente producto real llevará un id un poco más alto. Eso no es un
     *   dato del negocio.
     */
    private function casoEscrituraLotes(object $empresa, string $plano): array
    {
        $t0 = microtime(true);
        $marca = 'QA SMOKE ' . strtoupper(Str::random(6));
        $asserts = [];
        $motivo = null;
        $productoId = null;

        $anotar = function (string $nombre, bool $ok, ?string $detalle = null) use (&$asserts, &$motivo) {
            $asserts[] = ['nombre' => $nombre, 'ok' => $ok, 'detalle' => $detalle];
            if (! $ok && $motivo === null) $motivo = $nombre . ($detalle ? ": {$detalle}" : '');
            return $ok;
        };

        // El mecanismo de transacción + dobles vive ahora en enSandbox(): este
        // caso solo aporta el cuerpo. El catch interno se conserva tal cual
        // estaba (no es "el mecanismo de la transacción", es cómo este caso
        // en concreto reporta un fallo a medio camino) para no cambiar ni el
        // comportamiento ni los asserts.
        $this->enSandbox(function () use ($empresa, $plano, $marca, $anotar, &$productoId, &$asserts, &$motivo) {
            try {
                // 1. Alta del producto.
                $alta = $this->peticion('POST', 'api/products', [
                    'name' => $marca, 'price' => 10, 'cost' => 6, 'stock' => 0, 'force' => 1,
                ], $empresa, $plano);
                $productoId = $alta['json']['id'] ?? null;
                if (! $anotar('el alta del producto responde 201', $alta['http'] === 201, 'HTTP ' . $alta['http'] . ' ' . mb_substr((string) $alta['texto'], 0, 160))
                    || ! $anotar('el alta devuelve el id', (int) $productoId > 0)) {
                    throw new \RuntimeException('sin producto que probar');
                }

                // 2. Los dos lotes, en UN bloque: el camino que reventaba.
                $lotes = [
                    ['lot_number' => $marca . '-A', 'expiry_date' => '2030-01-31', 'qty' => 7,  'cost' => 6,   'price' => 10],
                    ['lot_number' => $marca . '-B', 'expiry_date' => '2030-06-30', 'qty' => 12, 'cost' => 6.5, 'price' => 11],
                ];
                $bulk = $this->peticion('POST', "api/products/{$productoId}/lots/bulk", ['lots' => $lotes], $empresa, $plano);
                $anotar('guardar lotes en bloque responde 201', $bulk['http'] === 201, 'HTTP ' . $bulk['http'] . ' ' . mb_substr((string) $bulk['texto'], 0, 160));
                $anotar('el servidor dice que creó los dos', (int) ($bulk['json']['created'] ?? 0) === 2, 'created=' . ($bulk['json']['created'] ?? '—'));

                // 3. Lo que quedó escrito, leído de vuelta.
                $lista = $this->peticion('GET', "api/products/{$productoId}/lots", null, $empresa, $plano);
                $filas = is_array($lista['json']) ? $lista['json'] : [];
                $anotar('los dos lotes se leen de vuelta', count($filas) === 2, count($filas) . ' fila(s)');

                $stock = (float) DB::table('products')->where('id', $productoId)->value('stock');
                $anotar('el stock del producto quedó en 19', abs($stock - 19) < 0.001, 'stock=' . $stock);

                // La sucursal: si la instancia tiene la columna, un lote sin ella
                // nace invisible para todo lo que filtra por sede. Solo se exige
                // cuando la petición trae sucursal en contexto; sin ella, NULL es
                // la respuesta correcta y exigir otra cosa sería inventar.
                if (Schema::hasColumn('product_lots', 'branch_id') && app()->has('branch_id') && app('branch_id')) {
                    $sinSede = 0;
                    foreach ($filas as $f) { if (($f['branch_id'] ?? null) === null) $sinSede++; }
                    $anotar('ningún lote quedó sin sucursal', $sinSede === 0, $sinSede . ' sin branch_id');
                }

                // 4. El borrado, por sus propias rutas: también es un camino de
                //    escritura y también puede estar roto.
                $borrados = 0;
                foreach ($filas as $f) {
                    if (! isset($f['id'])) continue;
                    $del = $this->peticion('DELETE', "api/products/{$productoId}/lots/{$f['id']}", null, $empresa, $plano);
                    if ($del['http'] >= 200 && $del['http'] < 300) $borrados++;
                }
                $anotar('los lotes se borran por su ruta', $borrados === count($filas), $borrados . '/' . count($filas));

                $delProd = $this->peticion('DELETE', "api/products/{$productoId}", null, $empresa, $plano);
                $anotar('el producto se borra por su ruta', $delProd['http'] >= 200 && $delProd['http'] < 300, 'HTTP ' . $delProd['http']);
            } catch (\Throwable $e) {
                if ($motivo === null) $motivo = $e->getMessage();
                $asserts[] = ['nombre' => 'el caso llegó hasta el final', 'ok' => false, 'detalle' => mb_substr($e->getMessage(), 0, 200)];
            }
        });

        // Y se comprueba que de verdad no quedó nada. Un «lo deshice» sin mirar
        // es exactamente cómo se llenan de basura las bases de producción.
        $residuo = (int) DB::table('products')->where('name', $marca)->count();
        $anotar('no queda rastro en la base', $residuo === 0, $residuo . ' fila(s) con el nombre de prueba');

        $fallos = count(array_filter($asserts, fn ($a) => ! $a['ok']));

        return [
            'id'          => 'API-LOTES-ESCRITURA',
            'metodo'      => 'POST · DELETE',
            'titulo'      => 'GUARDAR LOTES EN BLOQUE, DE VERDAD Y DESHECHO',
            'cubre'       => 'POST products · POST lots/bulk · DELETE lots · DELETE products',
            'capa'        => 'back',
            'runner'      => 'smoke',
            'vista'       => 'api/products/{id}/lots/bulk',
            'rol'         => 'admin',
            'explicacion' => 'Se ejecuta dentro de una transacción que siempre se deshace: la base queda como estaba.',
            'http'        => null,
            'duracion_ms' => (int) round((microtime(true) - $t0) * 1000),
            'resultado'   => $fallos > 0 ? 'error' : 'ok',
            'motivo'      => $fallos > 0 ? $motivo : null,
            'asserts'     => $asserts,
        ];
    }

    /**
     * MONTA LOS DOBLES Y LA TRANSACCIÓN QUE SIEMPRE SE DESHACE — el mecanismo
     * común para cualquier caso que necesite ejecutar un camino de escritura
     * de verdad, sin repetirlo en cada uno.
     *
     * ── QUÉ PROBLEMA RESUELVE ────────────────────────────────────────────
     * casoEscrituraLotes() ya demostró que hay fallos que solo se ven
     * ejecutando (una validación que rechaza de más, una columna que falta
     * en una instancia, un 500 del motor de base): no basta con leer el
     * código. Pero antes manejaba la transacción a mano, y cada caso nuevo
     * que quisiera ejecutar algo real tendría que repetir el mismo
     * DB::beginTransaction()/rollBack() — justo la redundancia que este
     * método evita. Un solo sitio abre la transacción, monta los dobles de
     * salida, ejecuta $fn() y SIEMPRE deshace, pase lo que pase dentro.
     *
     * ── POR QUÉ ES SEGURO HACERLO EN LA BASE QUE VENDE ──────────────────
     * Mismo pacto que casoEscrituraLotes(): DB::beginTransaction() antes de
     * ejecutar, DB::rollBack() en un finally que se dispara aunque $fn()
     * lance una excepción (se comprueba con DB::transactionLevel() > 0,
     * igual que en el resto del fichero, antes de deshacer). A eso se le
     * suman los dobles de salida: mientras corre $fn(), Http::preventStrayRequests()
     * bloquea cualquier llamada por el facade Http de Laravel que no esté
     * declarada como fake, y Mail/Notification/Bus/Queue/Storage('s3') quedan
     * simulados. Así, aunque el código de $fn() intente golpear una API
     * externa, mandar un correo o encolar un job real, no sale nada del
     * proceso ni queda un archivo real en el almacén de objetos.
     *
     * ── QUÉ NO CUBRE ──────────────────────────────────────────────────────
     * Ver RUTAS_NO_SANDBOXEABLES: esas rutas NUNCA se ejecutan, ni siquiera
     * dentro de este sandbox, precisamente porque su egress no pasa por lo
     * que aquí se dobla. El propio veredicto del sandbox encontró una fuga
     * real DENTRO de una ruta que sí está en RUTAS_PROBADAS_POR_ESCRITURA:
     * POST /branches/transfer con generate_gre=true (y la empresa con
     * credenciales GRE cargadas) dispara BranchTransferController.php:230-239
     * → SunatGreService.php:135-145, que arma su propio cliente HTTP con
     * Greenter\Api — una librería con transporte propio, no el facade Http de
     * Laravel — y llama de verdad a la API GRE de SUNAT. Un caso que ejecute
     * esa ruta dentro de enSandbox() tiene que evitar generate_gre=true (o
     * una empresa sin credenciales GRE) mientras esa fuga siga sin cerrarse:
     * este método reduce el riesgo de fuga, no lo elimina para ese camino.
     * Tampoco cubre lo que escribe a disco fuera de Storage:: (unlink directo,
     * file_put_contents con storage_path()) ni lo que lanza un proceso aparte
     * (proc_open, shell_exec): ninguna ruta con eso se ejecuta nunca — está
     * en RUTAS_NO_SANDBOXEABLES, documentada, no mitigada.
     *
     * ── SOBRE EL CATCH DE PreventStrayRequestException, CON HONESTIDAD ─────
     * Todos los casos de escritura de hoy llaman a peticion(), que ejecuta la
     * ruta vía app(Kernel::class)->handle($request): el Kernel HTTP de
     * Laravel atrapa POR DENTRO cualquier excepción del controlador —incluida
     * esta— y la convierte en una Response (normalmente 500) antes de que
     * pueda subir como excepción de PHP hasta aquí. Así que, para el camino
     * de hoy, una fuga real por Http:: dentro de un controlador no cae en
     * este catch: aparece como 'http' => 500 en lo que devuelve peticion(), y
     * el caso lo reporta igual como fallo por ese camino (revisar sus propios
     * asserts de "responde 2xx"). El bloqueo real de la fuga (que no salga
     * nada a la red) es lo que preventStrayRequests() sigue garantizando
     * siempre; lo que NO está garantizado es que esta rama de código
     * específica sea la que lo cuente. Se deja el catch porque un caso futuro
     * que llame a Http:: DIRECTAMENTE (sin pasar por peticion()/Kernel) sí lo
     * dispararía tal cual está escrito.
     *
     * ── SOBRE EL "DES-FAKE" ───────────────────────────────────────────────
     * No se revierte Http::preventStrayRequests()/Mail::fake()/etc. de forma
     * explícita al terminar. En el modelo normal de PHP-FPM cada petición
     * HTTP arranca la aplicación desde cero, así que el estado de estos
     * facades fakeados no debería sobrevivir más allá de esta petición del
     * smoke. Dicho con cautela: esto NO se ha verificado en este entorno en
     * concreto (no se ha confirmado si alguna instancia corre bajo un modelo
     * de proceso largo-vivo tipo Octane, donde sí podría arrastrarse). Si
     * algún día un caso GET posterior en la MISMA petición empieza a fallar
     * de forma rara justo después de correr un caso de escritura, empezar a
     * sospechar por aquí antes que por la ruta en sí.
     *
     * @return array{ok: bool, resultado: mixed, fuga_detectada: ?string}
     */
    private function enSandbox(callable $fn): array
    {
        $abierta = false;
        $ok = true;
        $resultado = null;
        $fuga = null;

        // Montar los dobles va DENTRO del try: si Storage::fake('s3') u otro
        // reventara (entorno raro, disco de prueba sin permisos…), antes se
        // escapaba de este método sin capturar y abortaba TODA la corrida de
        // correrAhora() — justo lo que el propio comentario de más abajo dice
        // que un caso mal escrito no debe poder hacerle a los que vienen
        // detrás. Ahora ese fallo se reporta como fuga de ESTE caso, nada más.
        try {
            Http::preventStrayRequests();
            Mail::fake();
            Notification::fake();
            Bus::fake();
            Queue::fake();
            Storage::fake('s3');
            // App\Support\WhatsApp manda por curl directo, no por el facade
            // Http:: — preventStrayRequests() no lo ve. En modo prueba arma la
            // petición (número, texto/PDF, URL de Evolution) y la guarda en
            // WhatsApp::capturasDePrueba() en vez de mandarla; lo cubre CUALQUIER
            // caso que pase por aquí, no solo los que la usan a propósito.
            WhatsApp::activarModoPrueba();

            DB::beginTransaction();
            $abierta = true;
            $resultado = $fn();
        } catch (PreventStrayRequestException $e) {
            // Esto es justo lo que enSandbox() existe para atrapar: un
            // intento de salida real por el facade Http, bloqueado antes de
            // llegar a la red.
            $ok = false;
            $fuga = 'Salida real bloqueada por el sandbox: ' . $e->getMessage();
        } catch (\Throwable $e) {
            // Cualquier otro reviente dentro de $fn() también se reporta como
            // fuga en vez de tumbar la corrida entera: un caso futuro que no
            // envuelva su propio código en un try/catch (como sí hace
            // casoEscrituraLotes) no debe poder abortar los casos que vienen
            // detrás en correrAhora().
            $ok = false;
            $fuga = $e->getMessage();
        } finally {
            $capturasWa = WhatsApp::capturasDePrueba();
            WhatsApp::desactivarModoPrueba();
            try {
                if ($abierta && DB::transactionLevel() > 0) DB::rollBack();
            } catch (\Throwable $e) {
                Log::warning('ApiServiceSmoke: no se pudo deshacer la transacción de enSandbox(): ' . $e->getMessage());
            }
        }

        return ['ok' => $ok, 'resultado' => $resultado, 'fuga_detectada' => $fuga, 'wa_capturas' => $capturasWa];
    }

    /**
     * ABRE UNA CAJA DE PRUEBA SIN PASAR POR POST /cash/open.
     *
     * casoEscrituraVenta() y casoEscrituraMovimientoCaja() necesitan una caja
     * `status = 'open'` a nombre del MISMO user_id del token (el candado de
     * SaleController::store y el scope de CashSessionController::movement lo
     * exigen), pero abrir la caja no es lo que está bajo prueba en ninguno de
     * los dos casos — y POST /cash/open está en RUTAS_NO_SANDBOXEABLES
     * (CashSessionController.php:406, encolarAvisos(['caja'])). Por eso esto
     * es un INSERT directo, no una llamada a la ruta: vive dentro de la misma
     * transacción de enSandbox() que ya envuelve al caso que la llama, y
     * desaparece con el mismo rollback.
     *
     * El terminal_code es único (marca + aleatorio) para no chocar con el
     * índice parcial `cash_sessions_open_terminal_unique (company_id,
     * terminal_code) WHERE status = 'open'` si esa empresa ya tiene una caja
     * real abierta.
     */
    private function abrirCajaSandbox(object $empresa, string $marca): ?int
    {
        if (! Schema::hasTable('cash_sessions')) return null;

        $admin = $this->admin($empresa);
        if (! $admin) return null;

        $terminal = 'QA-SMOKE-' . strtoupper(Str::random(6));
        $datos = [
            'code'           => 'CAJA-' . $terminal,
            'user_id'        => $admin->id,
            'shift'          => 'QA',
            'opening_amount' => 100,
            'expected_cash'  => 100,
            'status'         => 'open',
            'opened_at'      => now(),
            'created_at'     => now(),
            'updated_at'     => now(),
        ];
        if (Schema::hasColumn('cash_sessions', 'terminal_code'))     $datos['terminal_code'] = $terminal;
        if (Schema::hasColumn('cash_sessions', 'store_code'))        $datos['store_code'] = 'QA';
        if (Schema::hasColumn('cash_sessions', 'opened_by_name'))    $datos['opened_by_name'] = $marca;
        if (Schema::hasColumn('cash_sessions', 'currency'))          $datos['currency'] = 'PEN';
        if (Schema::hasColumn('cash_sessions', 'approval_status'))   $datos['approval_status'] = 'none';
        if (Schema::hasColumn('cash_sessions', 'expected_yape'))     $datos['expected_yape'] = 0;
        if (Schema::hasColumn('cash_sessions', 'expected_plin'))     $datos['expected_plin'] = 0;
        if (Schema::hasColumn('cash_sessions', 'expected_card'))     $datos['expected_card'] = 0;
        if (Schema::hasColumn('cash_sessions', 'expected_transfer')) $datos['expected_transfer'] = 0;
        if (Schema::hasColumn('cash_sessions', 'company_id'))        $datos['company_id'] = $empresa->id;
        if (Schema::hasColumn('cash_sessions', 'branch_id') && app()->has('branch_id') && app('branch_id')) {
            $datos['branch_id'] = app('branch_id');
        }

        return (int) DB::table('cash_sessions')->insertGetId($datos);
    }

    /**
     * LA VENTA, DE VERDAD: producto → stock por compra → serie → caja → venta.
     *
     * POST /sales es el corazón del POS: valida caja, stock por sucursal (si
     * aplica), serie documentaria, fiado y promociones antes de descontar
     * FEFO y cerrar el comprobante. Ningún análisis estático ve una regla de
     * negocio de esas rechazando de más; hay que ejecutar la venta.
     *
     * El stock se siembra con POST /purchases (no con /products/{id}/lots/bulk):
     * es la ÚNICA ruta que, además de crear el lote, sube la pivote
     * `product_stock` vía BelongsToBranch::addBranchStock() cuando la empresa
     * tiene sucursales — justo lo que SaleController::validarStockDeSucursal()
     * exige. La caja se abre con abrirCajaSandbox() (ver su docblock: por qué
     * no pasa por POST /cash/open) y el producto es nuevo, así que no hay
     * ninguna promoción activa que reajuste el total esperado.
     */
    private function casoEscrituraVenta(object $empresa, string $plano): array
    {
        $t0 = microtime(true);
        $marca = 'QA SMOKE ' . strtoupper(Str::random(6));
        $asserts = [];
        $motivo = null;

        $anotar = function (string $nombre, bool $ok, ?string $detalle = null) use (&$asserts, &$motivo) {
            $asserts[] = ['nombre' => $nombre, 'ok' => $ok, 'detalle' => $detalle];
            if (! $ok && $motivo === null) $motivo = $nombre . ($detalle ? ": {$detalle}" : '');
            return $ok;
        };

        $this->enSandbox(function () use ($empresa, $plano, $marca, $anotar, &$asserts, &$motivo) {
            try {
                // 1. Producto QA con precio conocido (sin stock: lo da la compra).
                $alta = $this->peticion('POST', 'api/products', [
                    'name' => $marca, 'price' => 10, 'cost' => 6, 'stock' => 0, 'force' => 1,
                ], $empresa, $plano);
                $productoId = $alta['json']['id'] ?? null;
                if (! $anotar('el alta del producto responde 201', $alta['http'] === 201, 'HTTP ' . $alta['http'] . ' ' . mb_substr((string) $alta['texto'], 0, 160))
                    || ! $anotar('el alta devuelve el id', (int) $productoId > 0)) {
                    throw new \RuntimeException('sin producto que probar');
                }

                // 2. Stock por la única ruta que también siembra product_stock.
                $compra = $this->peticion('POST', 'api/purchases', [
                    'items' => [['product_id' => $productoId, 'qty' => 20, 'cost' => 6]],
                    'payment_mode' => 'Contado', 'auto_update_stock' => true,
                ], $empresa, $plano);
                $anotar('la compra que siembra stock responde 201', $compra['http'] === 201, 'HTTP ' . $compra['http'] . ' ' . mb_substr((string) $compra['texto'], 0, 160));

                // 3. Series por defecto: sin esto, con document_series vacía, la
                //    venta responde 422 "No existe una serie válida".
                $this->peticion('GET', 'api/document-series', null, $empresa, $plano);

                // 4. Caja abierta a nombre del mismo usuario del token.
                $cashId = $this->abrirCajaSandbox($empresa, $marca);
                if (! $anotar('se pudo preparar una caja abierta para la venta', $cashId !== null)) {
                    throw new \RuntimeException('sin caja para vender');
                }

                // 5. La venta.
                $venta = $this->peticion('POST', 'api/sales', [
                    'cash_session_id'    => $cashId,
                    'items'              => [['product_id' => $productoId, 'qty' => 2, 'unit_price' => 10]],
                    'payment_method'     => 'efectivo',
                    'payment_amount'     => 20,
                    'document_type'      => 'boleta',
                    'customer_name'      => $marca,
                    'customer_document'  => '00000000',
                ], $empresa, $plano);
                $ventaId = $venta['json']['id'] ?? null;
                if (! $anotar('la venta responde 201', $venta['http'] === 201, 'HTTP ' . $venta['http'] . ' ' . mb_substr((string) $venta['texto'], 0, 200))
                    || ! $anotar('la venta devuelve el id', (int) $ventaId > 0)) {
                    throw new \RuntimeException('la venta no se registró');
                }

                // 6. Lo que quedó escrito, leído de vuelta (directo de la tabla:
                //    no hay GET /sales/{id} en json, solo un documento imprimible).
                $fila = DB::table('sales')->where('id', $ventaId)->first();
                $anotar('la venta se lee de vuelta', $fila !== null);
                if ($fila) {
                    $anotar('el total quedó en 20', abs((float) $fila->total - 20) < 0.01, 'total=' . $fila->total);
                    $anotar('el tipo de documento es boleta', ($fila->document_type ?? null) === 'boleta', 'document_type=' . ($fila->document_type ?? '—'));
                }
                $items = DB::table('sale_items')->where('sale_id', $ventaId)->get();
                $anotar('la venta tiene un ítem', count($items) === 1, count($items) . ' ítem(s)');
            } catch (\Throwable $e) {
                if ($motivo === null) $motivo = $e->getMessage();
                $asserts[] = ['nombre' => 'el caso llegó hasta el final', 'ok' => false, 'detalle' => mb_substr($e->getMessage(), 0, 200)];
            }
        });

        $residuo = (int) DB::table('products')->where('name', $marca)->count();
        $anotar('no queda rastro en la base', $residuo === 0, $residuo . ' fila(s) con el nombre de prueba');

        $fallos = count(array_filter($asserts, fn ($a) => ! $a['ok']));

        return [
            'id'          => 'API-VENTA-ESCRITURA',
            'metodo'      => 'POST',
            'titulo'      => 'REGISTRAR UNA VENTA, DE VERDAD Y DESHECHA',
            'cubre'       => 'POST products · POST purchases · POST sales',
            'capa'        => 'back',
            'runner'      => 'smoke',
            'vista'       => 'api/sales',
            'rol'         => 'admin',
            'explicacion' => 'Se ejecuta dentro de una transacción que siempre se deshace: la base queda como estaba.',
            'http'        => null,
            'duracion_ms' => (int) round((microtime(true) - $t0) * 1000),
            'resultado'   => $fallos > 0 ? 'error' : 'ok',
            'motivo'      => $fallos > 0 ? $motivo : null,
            'asserts'     => $asserts,
        ];
    }

    /**
     * VALIDAR UN PEDIDO DE WHATSAPP: LA VENTA DE VERDAD, EL AVISO ARMADO Y NO MANDADO.
     *
     * `botica/wa-pedidos/{id}/validar` está en RUTAS_NO_SANDBOXEABLES: aceptar
     * un pedido crea una venta real por dentro (WaPedidoController::validar ->
     * ValidacionPedido::aceptar -> SaleController@store) y dispara DOS avisos
     * reales por curl directo (confirmación al cliente vía Avisos\Cola::drenar,
     * y el PDF del comprobante vía DocumentDeliveryController::enviar) — ninguno
     * pasa por el facade Http::, así que Http::preventStrayRequests() no los ve.
     *
     * Este caso SÍ la ejecuta, porque enSandbox() ahora monta DOS redes a la
     * vez: la transacción de base (la venta y el UPDATE de wa_pedidos se
     * deshacen en el rollback, igual que casoEscrituraVenta()) y
     * WhatsApp::activarModoPrueba() (el aviso se arma —número, texto, URL de
     * Evolution— y se guarda en capturasDePrueba() en vez de salir a la red).
     * Es la demostración concreta de "arma el JSON pero no lo envíes": el
     * pedido de prueba no llega al cliente porque el cliente no existe, tiene
     * un número de prueba, y lo que se comprueba es que la PETICIÓN quedó bien
     * armada, no que un WhatsApp haya salido.
     *
     * El pedido se inserta directo en `wa_pedidos` (igual que abrirCajaSandbox()
     * con `cash_sessions`: no hay POST público que cree uno, solo lo escribe el
     * bot al conversar) y el producto/stock/caja se preparan con el mismo
     * método que casoEscrituraVenta().
     */
    private function casoEscrituraWaPedidoValidar(object $empresa, string $plano): array
    {
        $t0 = microtime(true);
        $marca = 'QA SMOKE WA ' . strtoupper(Str::random(6));
        $asserts = [];
        $motivo = null;
        $numero = '519' . random_int(10000000, 99999999);

        $anotar = function (string $nombre, bool $ok, ?string $detalle = null) use (&$asserts, &$motivo) {
            $asserts[] = ['nombre' => $nombre, 'ok' => $ok, 'detalle' => $detalle];
            if (! $ok && $motivo === null) $motivo = $nombre . ($detalle ? ": {$detalle}" : '');
            return $ok;
        };

        $sandbox = $this->enSandbox(function () use ($empresa, $plano, $marca, $numero, $anotar, &$asserts, &$motivo) {
            try {
                // 1. Producto QA con precio conocido (sin stock: lo da la compra).
                $alta = $this->peticion('POST', 'api/products', [
                    'name' => $marca, 'price' => 10, 'cost' => 6, 'stock' => 0, 'force' => 1,
                ], $empresa, $plano);
                $productoId = $alta['json']['id'] ?? null;
                if (! $anotar('el alta del producto responde 201', $alta['http'] === 201, 'HTTP ' . $alta['http'] . ' ' . mb_substr((string) $alta['texto'], 0, 160))
                    || ! $anotar('el alta devuelve el id', (int) $productoId > 0)) {
                    throw new \RuntimeException('sin producto que probar');
                }

                // 2. Stock por la misma vía que casoEscrituraVenta() (la única
                //    que también siembra product_stock).
                $compra = $this->peticion('POST', 'api/purchases', [
                    'items' => [['product_id' => $productoId, 'qty' => 5, 'cost' => 6]],
                    'payment_mode' => 'Contado', 'auto_update_stock' => true,
                ], $empresa, $plano);
                $anotar('la compra que siembra stock responde 201', $compra['http'] === 201, 'HTTP ' . $compra['http'] . ' ' . mb_substr((string) $compra['texto'], 0, 160));

                $this->peticion('GET', 'api/document-series', null, $empresa, $plano);

                // 3. Caja abierta a nombre del mismo usuario del token.
                $cashId = $this->abrirCajaSandbox($empresa, $marca);
                if (! $anotar('se pudo preparar una caja abierta para la venta', $cashId !== null)) {
                    throw new \RuntimeException('sin caja para vender');
                }

                // 4. El pedido de WhatsApp, en estado "por_validar".
                $pedidoId = DB::table('wa_pedidos')->insertGetId([
                    'company_id'       => $empresa->id,
                    'numero'           => $numero,
                    'nombre'           => $marca,
                    'estado'           => 'por_validar',
                    'items'            => json_encode([['product_id' => $productoId, 'qty' => 2, 'precio' => 10]]),
                    'total'            => 20,
                    'modalidad'        => 'recojo',
                    'comprobante_tipo' => 'boleta',
                    'doc_cliente'      => '00000000',
                    'created_at'       => now(), 'updated_at' => now(),
                ]);

                // Cola::drenar() vuelve a mirar el interruptor de la empresa
                // (WhatsApp::config()['enabled']) al momento de mandar, no solo
                // al encolar — y lo descarta en silencio si está apagado, sin
                // ni pasar por WhatsApp::enviar() ni por tanto por la captura.
                // Se enciende aquí, en la misma transacción de enSandbox(): se
                // deshace con el resto, no toca el ajuste real de la empresa.
                \App\Support\GlobalSetting::set(WhatsApp::settingKey((int) $empresa->id, 'enabled'), '1');

                // 5. Aceptar el pedido: crea la venta de verdad y dispara los
                //    dos avisos reales, ambos capturados por el modo prueba de
                //    WhatsApp que enSandbox() ya dejó activo.
                $validar = $this->peticion('POST', "api/botica/wa-pedidos/{$pedidoId}/validar", [
                    'accion' => 'aceptar',
                ], $empresa, $plano);
                $ventaId = $validar['json']['sale_id'] ?? null;
                if (! $anotar('validar responde 200', $validar['http'] === 200, 'HTTP ' . $validar['http'] . ' ' . mb_substr((string) $validar['texto'], 0, 200))
                    || ! $anotar('devuelve un sale_id', (int) $ventaId > 0)) {
                    throw new \RuntimeException('el pedido no se validó');
                }

                // 6. Lo que quedó escrito.
                $filaPedido = DB::table('wa_pedidos')->where('id', $pedidoId)->first();
                $anotar('el pedido queda pagado', ($filaPedido->estado ?? null) === 'pagado', 'estado=' . ($filaPedido->estado ?? '—'));
                $anotar('el pedido quedó ligado a la venta', $filaPedido && (int) $filaPedido->sale_id === (int) $ventaId);
                $anotar('la venta se lee de vuelta', DB::table('sales')->where('id', $ventaId)->exists());
            } catch (\Throwable $e) {
                if ($motivo === null) $motivo = $e->getMessage();
                $asserts[] = ['nombre' => 'el caso llegó hasta el final', 'ok' => false, 'detalle' => mb_substr($e->getMessage(), 0, 200)];
            }
        });

        // 7. Lo que NO salió a la red: el aviso de confirmación se armó y se
        //    guardó, no se mandó. Se lee de wa_capturas, que enSandbox() saca
        //    ANTES de desactivar el modo prueba (ver su finally).
        $capturas = $sandbox['wa_capturas'] ?? [];
        $envio = null;
        foreach ($capturas as $c) {
            if (str_contains((string) ($c['ruta'] ?? ''), '/message/sendText/')) { $envio = $c; break; }
        }
        $anotar('el aviso de confirmación se armó y no se mandó', $envio !== null, count($capturas) . ' captura(s) en total');
        if ($envio) {
            $anotar('el JSON armado trae el número del pedido', ($envio['cuerpo']['number'] ?? null) === $numero, 'number=' . ($envio['cuerpo']['number'] ?? '—'));
        }
        if (! $sandbox['ok']) {
            $anotar('el sandbox no reportó fuga', false, (string) $sandbox['fuga_detectada']);
        }

        $residuoProducto = (int) DB::table('products')->where('name', $marca)->count();
        $residuoPedido = (int) DB::table('wa_pedidos')->where('numero', $numero)->count();
        $anotar('no queda rastro en la base', $residuoProducto === 0 && $residuoPedido === 0,
            $residuoProducto . ' producto(s) + ' . $residuoPedido . ' pedido(s) de prueba');

        $fallos = count(array_filter($asserts, fn ($a) => ! $a['ok']));

        return [
            'id'          => 'API-WAPEDIDO-VALIDAR',
            'metodo'      => 'POST',
            'titulo'      => 'VALIDAR PEDIDO DE WHATSAPP: VENTA DE VERDAD, AVISO ARMADO Y NO MANDADO',
            'cubre'       => 'POST botica/wa-pedidos/{id}/validar (no-sandboxeable, probada vía WhatsApp::activarModoPrueba())',
            'capa'        => 'back',
            'runner'      => 'smoke',
            'vista'       => 'api/botica/wa-pedidos/{id}/validar',
            'rol'         => 'admin',
            'explicacion' => 'Ruta marcada NO SANDBOXEABLE porque manda WhatsApp real por curl directo. Se ejecuta dentro de enSandbox() con WhatsApp::activarModoPrueba(): la venta corre y se deshace en la misma transacción, y el WhatsApp que dispararía (confirmación + PDF) se arma y se captura en vez de salir a la red.',
            'http'        => null,
            'duracion_ms' => (int) round((microtime(true) - $t0) * 1000),
            'resultado'   => $fallos > 0 ? 'error' : 'ok',
            'motivo'      => $fallos > 0 ? $motivo : null,
            'asserts'     => $asserts,
        ];
    }

    /**
     * LA COMPRA, DE VERDAD: producto → recepción de stock → lote → pivote.
     *
     * POST /purchases no tiene $request->validate(): son checks manuales
     * (item vacío, product_id/qty faltante), así que solo ejecutando se ve
     * si de verdad crea el lote (product_lots, quality_status='aprobado'),
     * actualiza products.stock y (si la empresa tiene sucursales) suma la
     * pivote product_stock — sin eso, la venta de casoEscrituraVenta()
     * fallaría "stock insuficiente en esta sucursal" sobre stock que sí
     * existe a nivel de empresa.
     */
    private function casoEscrituraCompra(object $empresa, string $plano): array
    {
        $t0 = microtime(true);
        $marca = 'QA SMOKE ' . strtoupper(Str::random(6));
        $asserts = [];
        $motivo = null;

        $anotar = function (string $nombre, bool $ok, ?string $detalle = null) use (&$asserts, &$motivo) {
            $asserts[] = ['nombre' => $nombre, 'ok' => $ok, 'detalle' => $detalle];
            if (! $ok && $motivo === null) $motivo = $nombre . ($detalle ? ": {$detalle}" : '');
            return $ok;
        };

        $this->enSandbox(function () use ($empresa, $plano, $marca, $anotar, &$asserts, &$motivo) {
            try {
                // 1. Producto QA (sin proveedor: provider_id es nullable y sin
                //    FK estricta comprobada en el controlador).
                $alta = $this->peticion('POST', 'api/products', [
                    'name' => $marca, 'price' => 10, 'cost' => 5, 'stock' => 0, 'force' => 1,
                ], $empresa, $plano);
                $productoId = $alta['json']['id'] ?? null;
                if (! $anotar('el alta del producto responde 201', $alta['http'] === 201, 'HTTP ' . $alta['http'] . ' ' . mb_substr((string) $alta['texto'], 0, 160))
                    || ! $anotar('el alta devuelve el id', (int) $productoId > 0)) {
                    throw new \RuntimeException('sin producto que probar');
                }

                // 2. La compra.
                $compra = $this->peticion('POST', 'api/purchases', [
                    'items' => [['product_id' => $productoId, 'qty' => 10, 'cost' => 5]],
                    'payment_mode' => 'Contado', 'auto_update_stock' => true,
                ], $empresa, $plano);
                $compraId = $compra['json']['id'] ?? null;
                if (! $anotar('la compra responde 201', $compra['http'] === 201, 'HTTP ' . $compra['http'] . ' ' . mb_substr((string) $compra['texto'], 0, 200))
                    || ! $anotar('la compra devuelve el id', (int) $compraId > 0)) {
                    throw new \RuntimeException('la compra no se registró');
                }

                // 3. Lo que quedó escrito, leído de vuelta por su propia ruta GET.
                $lectura = $this->peticion('GET', "api/purchases/{$compraId}", null, $empresa, $plano);
                $items = is_array($lectura['json']['items'] ?? null) ? $lectura['json']['items'] : [];
                $anotar('la compra se lee de vuelta con su ítem', $lectura['http'] === 200 && count($items) === 1, 'HTTP ' . $lectura['http'] . ' · ' . count($items) . ' ítem(s)');

                $stock = (float) DB::table('products')->where('id', $productoId)->value('stock');
                $anotar('el stock del producto quedó en 10', abs($stock - 10) < 0.001, 'stock=' . $stock);

                if (Schema::hasTable('product_lots') && Schema::hasColumn('product_lots', 'quality_status')) {
                    $estado = DB::table('product_lots')->where('product_id', $productoId)->value('quality_status');
                    $anotar('el lote quedó aprobado', $estado === 'aprobado', 'quality_status=' . ($estado ?? '—'));
                }
            } catch (\Throwable $e) {
                if ($motivo === null) $motivo = $e->getMessage();
                $asserts[] = ['nombre' => 'el caso llegó hasta el final', 'ok' => false, 'detalle' => mb_substr($e->getMessage(), 0, 200)];
            }
        });

        $residuo = (int) DB::table('products')->where('name', $marca)->count();
        $anotar('no queda rastro en la base', $residuo === 0, $residuo . ' fila(s) con el nombre de prueba');

        $fallos = count(array_filter($asserts, fn ($a) => ! $a['ok']));

        return [
            'id'          => 'API-COMPRA-ESCRITURA',
            'metodo'      => 'POST',
            'titulo'      => 'REGISTRAR UNA COMPRA, DE VERDAD Y DESHECHA',
            'cubre'       => 'POST products · POST purchases · GET purchases/{id}',
            'capa'        => 'back',
            'runner'      => 'smoke',
            'vista'       => 'api/purchases',
            'rol'         => 'admin',
            'explicacion' => 'Se ejecuta dentro de una transacción que siempre se deshace: la base queda como estaba.',
            'http'        => null,
            'duracion_ms' => (int) round((microtime(true) - $t0) * 1000),
            'resultado'   => $fallos > 0 ? 'error' : 'ok',
            'motivo'      => $fallos > 0 ? $motivo : null,
            'asserts'     => $asserts,
        ];
    }

    /**
     * EL TRASPASO ENTRE SUCURSALES, DE VERDAD: la pivote se mueve, no se cosmetiza.
     *
     * PENDIENTE (no error) sin la tabla `branches` o con menos de dos
     * sucursales ACTIVAS reales en la empresa: no se crean sucursales de
     * prueba (aparecerían en el selector real del dueño), así que sin ese
     * mínimo no hay nada seguro que ejecutar. También PENDIENTE sin
     * `product_stock`: BranchTransferController cae entonces a sumar
     * `product_lots.quantity` — una columna que el resto del sistema no usa y
     * que, si no existe en la instancia, puede terminar en un 500 de
     * Postgres sin capturar (visto leyendo el código, no en vivo); mejor no
     * ejercitar ese camino conocido como frágil.
     *
     * `generate_gre` se manda en `false`: con `true`, BranchTransferController
     * dispara SunatGreService, que arma su propio cliente HTTP con Greenter y
     * llama de verdad a SUNAT — la fuga que enSandbox() documenta como algo
     * que NO cubre.
     */
    private function casoEscrituraTraspaso(object $empresa, string $plano): array
    {
        $t0 = microtime(true);
        $marca = 'QA SMOKE ' . strtoupper(Str::random(6));

        $pendiente = function (string $motivo) use ($t0) {
            return [
                'id'          => 'API-TRASPASO-ESCRITURA',
            'metodo'      => 'POST',
                'titulo'      => 'TRASPASAR STOCK ENTRE SUCURSALES, DE VERDAD Y DESHECHO',
                'cubre'       => 'POST branches/transfer',
                'capa'        => 'back',
                'runner'      => 'smoke',
                'vista'       => 'api/branches/transfer',
                'rol'         => 'admin',
                'explicacion' => 'Requiere al menos dos sucursales activas reales y la pivote product_stock; sin eso, no hay fixture seguro que montar.',
                'http'        => null,
                'duracion_ms' => (int) round((microtime(true) - $t0) * 1000),
                'resultado'   => 'pendiente',
                'motivo'      => $motivo,
                'asserts'     => [],
            ];
        };

        if (! Schema::hasTable('branches')) {
            return $pendiente('La instancia no tiene tabla branches: sin sucursales que probar.');
        }
        if (! Schema::hasTable('product_stock')) {
            return $pendiente('La instancia no tiene product_stock: el camino de reserva (product_lots.quantity) es frágil y no se ejercita aquí.');
        }

        $branchIds = DB::table('branches')
            ->where('company_id', $empresa->id)->where('is_active', true)
            ->orderBy('id')->limit(2)->pluck('id')->all();
        if (count($branchIds) < 2) {
            return $pendiente('La empresa activa tiene menos de dos sucursales activas: ' . count($branchIds) . '.');
        }
        [$fromBranchId, $toBranchId] = $branchIds;

        $asserts = [];
        $motivo = null;
        $anotar = function (string $nombre, bool $ok, ?string $detalle = null) use (&$asserts, &$motivo) {
            $asserts[] = ['nombre' => $nombre, 'ok' => $ok, 'detalle' => $detalle];
            if (! $ok && $motivo === null) $motivo = $nombre . ($detalle ? ": {$detalle}" : '');
            return $ok;
        };

        $this->enSandbox(function () use ($empresa, $plano, $marca, $fromBranchId, $toBranchId, $anotar, &$asserts, &$motivo) {
            try {
                // 1. Producto QA.
                $alta = $this->peticion('POST', 'api/products', [
                    'name' => $marca, 'price' => 10, 'cost' => 5, 'stock' => 0, 'force' => 1,
                ], $empresa, $plano);
                $productoId = $alta['json']['id'] ?? null;
                if (! $anotar('el alta del producto responde 201', $alta['http'] === 201, 'HTTP ' . $alta['http'] . ' ' . mb_substr((string) $alta['texto'], 0, 160))
                    || ! $anotar('el alta devuelve el id', (int) $productoId > 0)) {
                    throw new \RuntimeException('sin producto que probar');
                }

                // 2. Stock EN LA SUCURSAL DE ORIGEN concreta (X-Branch-Id): así
                //    BelongsToBranch::addBranchStock() siembra la pivote justo
                //    ahí, no en la sucursal default de la empresa.
                $compra = $this->peticion('POST', 'api/purchases', [
                    'items' => [['product_id' => $productoId, 'qty' => 5, 'cost' => 5]],
                    'auto_update_stock' => true,
                ], $empresa, $plano, ['X-Branch-Id' => (string) $fromBranchId]);
                $anotar('la compra en la sucursal de origen responde 201', $compra['http'] === 201, 'HTTP ' . $compra['http'] . ' ' . mb_substr((string) $compra['texto'], 0, 160));

                $antesOrigen = (float) (DB::table('product_stock')->where('branch_id', $fromBranchId)->where('product_id', $productoId)->value('stock') ?? 0);
                $antesDestino = (float) (DB::table('product_stock')->where('branch_id', $toBranchId)->where('product_id', $productoId)->value('stock') ?? 0);

                // 3. El traspaso.
                $traspaso = $this->peticion('POST', 'api/branches/transfer', [
                    'from_branch_id' => $fromBranchId,
                    'to_branch_id'   => $toBranchId,
                    'items'          => [['product_id' => $productoId, 'qty' => 1]],
                    'notes'          => $marca . ' traspaso',
                    'generate_gre'   => false,
                ], $empresa, $plano);
                $ok = (bool) ($traspaso['json']['ok'] ?? false);
                if (! $anotar('el traspaso responde 201', $traspaso['http'] === 201, 'HTTP ' . $traspaso['http'] . ' ' . mb_substr((string) $traspaso['texto'], 0, 200))
                    || ! $anotar('el traspaso dice ok', $ok, json_encode($traspaso['json']))) {
                    throw new \RuntimeException('el traspaso no se registró');
                }

                // 4. La pivote se movió de verdad (no un movimiento cosmético).
                $despuesOrigen = (float) (DB::table('product_stock')->where('branch_id', $fromBranchId)->where('product_id', $productoId)->value('stock') ?? 0);
                $despuesDestino = (float) (DB::table('product_stock')->where('branch_id', $toBranchId)->where('product_id', $productoId)->value('stock') ?? 0);
                $anotar('la sucursal de origen bajó en 1', abs(($antesOrigen - $despuesOrigen) - 1) < 0.001, "{$antesOrigen} → {$despuesOrigen}");
                $anotar('la sucursal de destino subió en 1', abs(($despuesDestino - $antesDestino) - 1) < 0.001, "{$antesDestino} → {$despuesDestino}");
            } catch (\Throwable $e) {
                if ($motivo === null) $motivo = $e->getMessage();
                $asserts[] = ['nombre' => 'el caso llegó hasta el final', 'ok' => false, 'detalle' => mb_substr($e->getMessage(), 0, 200)];
            }
        });

        $residuo = (int) DB::table('products')->where('name', $marca)->count();
        $anotar('no queda rastro en la base', $residuo === 0, $residuo . ' fila(s) con el nombre de prueba');

        $fallos = count(array_filter($asserts, fn ($a) => ! $a['ok']));

        return [
            'id'          => 'API-TRASPASO-ESCRITURA',
            'metodo'      => 'POST',
            'titulo'      => 'TRASPASAR STOCK ENTRE SUCURSALES, DE VERDAD Y DESHECHO',
            'cubre'       => 'POST products · POST purchases · POST branches/transfer',
            'capa'        => 'back',
            'runner'      => 'smoke',
            'vista'       => 'api/branches/transfer',
            'rol'         => 'admin',
            'explicacion' => 'Se ejecuta dentro de una transacción que siempre se deshace: la base queda como estaba.',
            'http'        => null,
            'duracion_ms' => (int) round((microtime(true) - $t0) * 1000),
            'resultado'   => $fallos > 0 ? 'error' : 'ok',
            'motivo'      => $fallos > 0 ? $motivo : null,
            'asserts'     => $asserts,
        ];
    }

    /**
     * EL ALTA DE CLIENTE, DE VERDAD Y DESHECHA.
     *
     * El único riesgo real de este fixture no es la ruta: es el dato. El
     * `customer_document` de prueba NO puede ser un valor fijo como
     * "00000000" — es exactamente el documento genérico que un POS real usa
     * para el cliente anónimo de mostrador, y CustomerController::upsertCustomer()
     * hace `updateOrInsert` por `customer_document`: un valor fijo pisaría
     * (dentro del sandbox, pero pisaría) la ficha real de ese cliente
     * genérico con el nombre "QA SMOKE …". Por eso el documento es aleatorio.
     */
    private function casoEscrituraCliente(object $empresa, string $plano): array
    {
        $t0 = microtime(true);
        $marca = 'QA SMOKE ' . strtoupper(Str::random(6));
        // 8 dígitos, pero NUNCA "00000000": ver el docblock de arriba.
        $documento = (string) random_int(10000001, 99999998);
        $asserts = [];
        $motivo = null;

        $anotar = function (string $nombre, bool $ok, ?string $detalle = null) use (&$asserts, &$motivo) {
            $asserts[] = ['nombre' => $nombre, 'ok' => $ok, 'detalle' => $detalle];
            if (! $ok && $motivo === null) $motivo = $nombre . ($detalle ? ": {$detalle}" : '');
            return $ok;
        };

        $this->enSandbox(function () use ($empresa, $plano, $marca, $documento, $anotar, &$asserts, &$motivo) {
            try {
                if (! Schema::hasTable('customers')) {
                    throw new \RuntimeException('la instancia no tiene tabla customers');
                }

                // 1. El alta.
                $alta = $this->peticion('POST', 'api/customers', [
                    'customer_name'     => $marca,
                    'customer_document' => $documento,
                    'phone'             => '999999999',
                ], $empresa, $plano);
                $clienteId = $alta['json']['id'] ?? null;
                if (! $anotar('el alta responde 201', $alta['http'] === 201, 'HTTP ' . $alta['http'] . ' ' . mb_substr((string) $alta['texto'], 0, 160))
                    || ! $anotar('el alta devuelve el id', (int) $clienteId > 0)) {
                    throw new \RuntimeException('sin cliente que probar');
                }

                // 2. Lo que quedó escrito, leído de vuelta por su propia ruta GET.
                $lectura = $this->peticion('GET', "api/customers/{$clienteId}", null, $empresa, $plano);
                $anotar('el cliente se lee de vuelta', $lectura['http'] === 200, 'HTTP ' . $lectura['http']);
                $anotar('el nombre quedó como se mandó', ($lectura['json']['customer_name'] ?? null) === $marca, 'customer_name=' . ($lectura['json']['customer_name'] ?? '—'));
                $anotar('el documento quedó como se mandó', ($lectura['json']['customer_document'] ?? null) === $documento, 'customer_document=' . ($lectura['json']['customer_document'] ?? '—'));
            } catch (\Throwable $e) {
                if ($motivo === null) $motivo = $e->getMessage();
                $asserts[] = ['nombre' => 'el caso llegó hasta el final', 'ok' => false, 'detalle' => mb_substr($e->getMessage(), 0, 200)];
            }
        });

        $residuo = (int) DB::table('customers')->where('customer_document', $documento)->count();
        $anotar('no queda rastro en la base', $residuo === 0, $residuo . ' fila(s) con el documento de prueba');

        $fallos = count(array_filter($asserts, fn ($a) => ! $a['ok']));

        return [
            'id'          => 'API-CLIENTE-ESCRITURA',
            'metodo'      => 'POST',
            'titulo'      => 'DAR DE ALTA UN CLIENTE, DE VERDAD Y DESHECHO',
            'cubre'       => 'POST customers · GET customers/{id}',
            'capa'        => 'back',
            'runner'      => 'smoke',
            'vista'       => 'api/customers',
            'rol'         => 'admin',
            'explicacion' => 'Se ejecuta dentro de una transacción que siempre se deshace: la base queda como estaba.',
            'http'        => null,
            'duracion_ms' => (int) round((microtime(true) - $t0) * 1000),
            'resultado'   => $fallos > 0 ? 'error' : 'ok',
            'motivo'      => $fallos > 0 ? $motivo : null,
            'asserts'     => $asserts,
        ];
    }

    /**
     * EL MOVIMIENTO DE CAJA, DE VERDAD Y DESHECHO.
     *
     * La caja la abre abrirCajaSandbox() (INSERT directo: ver su docblock
     * sobre por qué POST /cash/open queda fuera). Lo que SÍ se ejecuta por su
     * propia ruta es lo único de la lista de escritura: POST
     * /cash/{id}/movements. `type=ingreso` con un monto pequeño a propósito:
     * un 'retiro'/'gasto' resta del esperado y |monto| >= 500 deja el
     * movimiento en approval_status='pending', ensuciando el flujo de
     * aprobaciones para nada.
     */
    private function casoEscrituraMovimientoCaja(object $empresa, string $plano): array
    {
        $t0 = microtime(true);
        $marca = 'QA SMOKE ' . strtoupper(Str::random(6));
        $razon = $marca . ' ingreso de prueba';
        $asserts = [];
        $motivo = null;

        $anotar = function (string $nombre, bool $ok, ?string $detalle = null) use (&$asserts, &$motivo) {
            $asserts[] = ['nombre' => $nombre, 'ok' => $ok, 'detalle' => $detalle];
            if (! $ok && $motivo === null) $motivo = $nombre . ($detalle ? ": {$detalle}" : '');
            return $ok;
        };

        $this->enSandbox(function () use ($empresa, $plano, $razon, $marca, $anotar, &$asserts, &$motivo) {
            try {
                $cashId = $this->abrirCajaSandbox($empresa, $marca);
                if (! $anotar('se pudo preparar una caja abierta', $cashId !== null)) {
                    throw new \RuntimeException('sin caja para el movimiento');
                }

                // El movimiento.
                $mov = $this->peticion('POST', "api/cash/{$cashId}/movements", [
                    'type'   => 'ingreso',
                    'method' => 'efectivo',
                    'amount' => 25,
                    'reason' => $razon,
                ], $empresa, $plano);
                if (! $anotar('el movimiento responde 201', $mov['http'] === 201, 'HTTP ' . $mov['http'] . ' ' . mb_substr((string) $mov['texto'], 0, 200))) {
                    throw new \RuntimeException('el movimiento no se registró');
                }

                // Lo que quedó escrito, leído de vuelta.
                $fila = DB::table('cash_movements')->where('cash_session_id', $cashId)->where('reason', $razon)->first();
                $anotar('el movimiento se lee de vuelta', $fila !== null);
                if ($fila) {
                    $anotar('quedó con signo positivo (ingreso)', (float) $fila->amount > 0, 'amount=' . $fila->amount);
                }
            } catch (\Throwable $e) {
                if ($motivo === null) $motivo = $e->getMessage();
                $asserts[] = ['nombre' => 'el caso llegó hasta el final', 'ok' => false, 'detalle' => mb_substr($e->getMessage(), 0, 200)];
            }
        });

        $residuo = (int) DB::table('cash_movements')->where('reason', $razon)->count();
        $anotar('no queda rastro en la base', $residuo === 0, $residuo . ' fila(s) con la razón de prueba');

        $fallos = count(array_filter($asserts, fn ($a) => ! $a['ok']));

        return [
            'id'          => 'API-MOVIMIENTO-CAJA-ESCRITURA',
            'metodo'      => 'POST',
            'titulo'      => 'REGISTRAR UN MOVIMIENTO DE CAJA, DE VERDAD Y DESHECHO',
            'cubre'       => 'POST cash/{id}/movements',
            'capa'        => 'back',
            'runner'      => 'smoke',
            'vista'       => 'api/cash/{id}/movements',
            'rol'         => 'admin',
            'explicacion' => 'Se ejecuta dentro de una transacción que siempre se deshace: la base queda como estaba.',
            'http'        => null,
            'duracion_ms' => (int) round((microtime(true) - $t0) * 1000),
            'resultado'   => $fallos > 0 ? 'error' : 'ok',
            'motivo'      => $fallos > 0 ? $motivo : null,
            'asserts'     => $asserts,
        ];
    }

    /**
     * LA SERIE DOCUMENTARIA, DE VERDAD, CREADA Y BORRADA.
     *
     * PENDIENTE (no error) si el servidor no tiene SUNAT_MASTER_KEY
     * configurada: requireMasterAccess() aborta con 503 antes de tocar la
     * base, así que no hay nada que ejecutar — y ni la clave ni el token
     * HMAC se imprimen nunca, solo se verifica con un booleano que la env
     * var no esté vacía.
     *
     * La serie es aleatoria ('B' + 3 caracteres) para no chocar con las
     * semillas por defecto (B001…) ni con otra corrida del propio smoke, y
     * cumple validateSeriesPrefix() (primera letra 'B' para 'boleta'). Al
     * final se borra por su propia ruta DELETE (misma requireMasterAccess):
     * destroy() la desactiva en vez de borrarla si ya la usó una venta, así
     * que conviene hacerlo antes de que cualquier otra cosa la use — aquí no
     * la usa nada más, así que el borrado debe ser real.
     */
    private function casoEscrituraSerie(object $empresa, string $plano): array
    {
        $t0 = microtime(true);

        $pendiente = function (string $motivo) use ($t0) {
            return [
                'id'          => 'API-SERIE-ESCRITURA',
            'metodo'      => 'POST · DELETE',
                'titulo'      => 'CREAR Y BORRAR UNA SERIE DOCUMENTARIA, DE VERDAD',
                'cubre'       => 'POST document-series · DELETE document-series/{id}',
                'capa'        => 'back',
                'runner'      => 'smoke',
                'vista'       => 'api/document-series',
                'rol'         => 'admin',
                'explicacion' => 'requireMasterAccess() exige SUNAT_MASTER_KEY en el servidor; sin ella, la ruta aborta con 503 antes de tocar la base.',
                'http'        => null,
                'duracion_ms' => (int) round((microtime(true) - $t0) * 1000),
                'resultado'   => 'pendiente',
                'motivo'      => $motivo,
                'asserts'     => [],
            ];
        };

        // NUNCA se imprime la clave ni el token: solo un booleano.
        $claveMaestra = trim((string) env('SUNAT_MASTER_KEY', ''));
        if ($claveMaestra === '') {
            return $pendiente('SUNAT_MASTER_KEY no está configurada en este servidor (verificado con un booleano, sin exponer el valor).');
        }
        if (! Schema::hasTable('document_series')) {
            return $pendiente('La instancia no tiene tabla document_series.');
        }

        $marca = 'QA SMOKE ' . strtoupper(Str::random(6));
        $serie = 'B' . strtoupper(Str::random(3));
        $tokenAcceso = hash_hmac('sha256', $claveMaestra, (string) config('app.key', 'eule-sunat'));
        $asserts = [];
        $motivo = null;

        $anotar = function (string $nombre, bool $ok, ?string $detalle = null) use (&$asserts, &$motivo) {
            $asserts[] = ['nombre' => $nombre, 'ok' => $ok, 'detalle' => $detalle];
            if (! $ok && $motivo === null) $motivo = $nombre . ($detalle ? ": {$detalle}" : '');
            return $ok;
        };

        $this->enSandbox(function () use ($empresa, $plano, $marca, $serie, $tokenAcceso, $anotar, &$asserts, &$motivo) {
            try {
                $cabecera = ['X-SUNAT-ACCESS-TOKEN' => $tokenAcceso];

                // 1. El alta.
                $alta = $this->peticion('POST', 'api/document-series', [
                    'document_type' => 'boleta',
                    'series'        => $serie,
                    'description'   => $marca,
                    'active'        => true,
                    'is_default'    => false,
                ], $empresa, $plano, $cabecera);
                $serieId = $alta['json']['id'] ?? null;
                if (! $anotar('el alta responde 201', $alta['http'] === 201, 'HTTP ' . $alta['http'] . ' ' . mb_substr((string) $alta['texto'], 0, 160))
                    || ! $anotar('el alta devuelve el id', (int) $serieId > 0)) {
                    throw new \RuntimeException('sin serie que probar');
                }

                // 2. Lo que quedó escrito, leído de vuelta (directo de la tabla:
                //    no hay GET de una sola serie por id, solo /preview).
                $fila = DB::table('document_series')->where('id', $serieId)->first();
                $anotar('la serie se lee de vuelta', $fila !== null);
                if ($fila) {
                    $anotar('la serie quedó como se mandó', ($fila->series ?? null) === $serie, 'series=' . ($fila->series ?? '—'));
                    // Postgres vía PDO puede devolver el boolean como 't'/'f': un
                    // (bool) casteado a secas da true incluso para 'f' (string no
                    // vacía), así que se compara contra los valores reales posibles
                    // en vez de confiar en el cast.
                    $anotar('quedó activa', in_array($fila->active, [true, 1, '1', 't', 'true'], true), 'active=' . json_encode($fila->active ?? null));
                }

                // 3. El borrado, por su propia ruta (también es un camino de
                //    escritura y también puede estar roto).
                $borrado = $this->peticion('DELETE', "api/document-series/{$serieId}", null, $empresa, $plano, $cabecera);
                $anotar('el borrado responde 200', $borrado['http'] === 200, 'HTTP ' . $borrado['http'] . ' ' . mb_substr((string) $borrado['texto'], 0, 160));
            } catch (\Throwable $e) {
                if ($motivo === null) $motivo = $e->getMessage();
                $asserts[] = ['nombre' => 'el caso llegó hasta el final', 'ok' => false, 'detalle' => mb_substr($e->getMessage(), 0, 200)];
            }
        });

        $residuo = (int) DB::table('document_series')->where('series', $serie)->count();
        $anotar('no queda rastro en la base', $residuo === 0, $residuo . ' fila(s) con la serie de prueba');

        $fallos = count(array_filter($asserts, fn ($a) => ! $a['ok']));

        return [
            'id'          => 'API-SERIE-ESCRITURA',
            'metodo'      => 'POST · DELETE',
            'titulo'      => 'CREAR Y BORRAR UNA SERIE DOCUMENTARIA, DE VERDAD',
            'cubre'       => 'POST document-series · DELETE document-series/{id}',
            'capa'        => 'back',
            'runner'      => 'smoke',
            'vista'       => 'api/document-series',
            'rol'         => 'admin',
            'explicacion' => 'Se ejecuta dentro de una transacción que siempre se deshace: la base queda como estaba.',
            'http'        => null,
            'duracion_ms' => (int) round((microtime(true) - $t0) * 1000),
            'resultado'   => $fallos > 0 ? 'error' : 'ok',
            'motivo'      => $fallos > 0 ? $motivo : null,
            'asserts'     => $asserts,
        ];
    }

    /**
     * NINGUNA RUTA DOCUMENTADA COMO "NUNCA SE EJECUTA" SE PRUEBA TAMBIÉN POR ESCRITURA.
     *
     * Las dos listas (RUTAS_NO_SANDBOXEABLES y RUTAS_PROBADAS_POR_ESCRITURA)
     * son un contrato escrito a mano: la primera dice "esto manda un
     * WhatsApp/SOAP/proceso real, no lo toques"; la segunda dice "esto sí se
     * ejecuta dentro de enSandbox()". Si algún día alguien añade una ruta a
     * ambas a la vez —por descuido, al copiar una lista sobre la otra—, el
     * smoke empezaría a ejecutar de verdad algo que su propia documentación
     * dice que nunca se debe ejecutar. Eso es más grave que cualquier fallo
     * normal del reporte, así que sale en rojo.
     *
     * Es solo lectura: compara dos constantes del propio fichero, no llama a
     * ninguna ruta ni toca la base.
     */
    private function casoNoSandboxeables(): array
    {
        $t0 = microtime(true);
        $solapadas = array_values(array_intersect(array_keys(self::RUTAS_NO_SANDBOXEABLES), self::RUTAS_PROBADAS_POR_ESCRITURA));
        $hay = count($solapadas) > 0;

        return [
            'id'          => 'API-NO-SANDBOXEABLES',
            'metodo'      => null,
            'titulo'      => 'NINGUNA RUTA NO-SANDBOXEABLE SE PRUEBA TAMBIÉN POR ESCRITURA',
            'cubre'       => count(self::RUTAS_NO_SANDBOXEABLES) . ' rutas documentadas como no-sandboxeables',
            'capa'        => 'back',
            'runner'      => 'smoke',
            'vista'       => 'RUTAS_NO_SANDBOXEABLES / RUTAS_PROBADAS_POR_ESCRITURA',
            'rol'         => 'admin',
            'explicacion' => 'Solo lectura: compara dos listas fijas del propio fichero, no ejecuta ni consume nada.',
            'http'        => null,
            'duracion_ms' => (int) round((microtime(true) - $t0) * 1000),
            'resultado'   => $hay ? 'error' : 'ok',
            'motivo'      => $hay
                ? 'Error de configuración: aparecen en ambas listas a la vez: ' . implode(' · ', $solapadas)
                : null,
            'asserts'     => [
                ['nombre' => 'hay rutas documentadas como no-sandboxeables', 'ok' => count(self::RUTAS_NO_SANDBOXEABLES) > 0,
                 'detalle' => count(self::RUTAS_NO_SANDBOXEABLES) . ' ruta(s)'],
                ['nombre' => 'ninguna se prueba también por escritura', 'ok' => ! $hay,
                 'detalle' => $hay ? count($solapadas) . ' solapada(s)' : null],
            ],
        ];
    }

    /**
     * TODA RUTA POST DE LA API TIENE DUEÑO: SANDBOX O "NUNCA SE EJECUTA".
     *
     * Es el guardia de deriva. El smoke solo consume GET (casoRutasResuelven
     * y casoLlamadasInternas ya cubren que la clase/método existan) y solo
     * EJECUTA por escritura las 6 rutas de RUTAS_PROBADAS_POR_ESCRITURA; todo
     * lo demás que escribe queda, a propósito, sin ejecutar. Pero "a
     * propósito" solo vale mientras alguien lo revisó: si mañana se añade una
     * ruta POST nueva y nadie la mete en ninguna de las dos listas, nadie se
     * entera de que quedó sin triar — ni se prueba por escritura, ni está
     * documentada como que no debe probarse. Este caso lo dice en el momento,
     * en vez de descubrirlo meses después leyendo el código a mano.
     *
     * Recorre TODAS las rutas `api/` con verbo POST, normaliza el nombre del
     * parámetro de cada una (`{token}`, `{slug}`, `{lotId}`… todos pasan a
     * `{id}`) para poder comparar por FORMA contra las dos listas —que también
     * se normalizan igual—, y cuenta cuántas quedan sin triar. Es solo
     * lectura: recorre Route::getRoutes(), no llama a nada.
     *
     * CON HONESTIDAD SOBRE EL ESTADO DE HOY (21-09-2026): de 324 rutas POST,
     * solo 46 están triadas (8 probadas + 38 documentadas como no
     * sandboxeables) — las otras 278 son la parte de "F2 · seis rutas por
     * valor comercial" que el propio plan (§5, "Lo que este plan NO hace")
     * dijo explícitamente que no cubre. Por eso el resultado es 'pendiente',
     * no 'error', mientras queden sin triar: 'error' aquí significaría "algo
     * se rompió", y lo que hay es trabajo por hacer, ya conocido y con su
     * excusa — la misma distinción que el resto del fichero hace en todas
     * partes ("no inventa verde: lo que no se consume sale PENDIENTE con su
     * excusa"). Sin un histórico guardado de qué ya se sabía sin triar, este
     * caso no puede distinguir "backlog de siempre" de "ruta nueva que nadie
     * miró" — así que no finge que sí puede: cuenta, nombra una muestra, y
     * deja que el número baje con cada F2 nueva que se añada. El día que
     * llegue a 0, ESE día si aparece una ruta sin triar sí es una señal real
     * de que alguien se saltó el triaje, y ahí sí tendría sentido escalarlo a
     * 'error'.
     */
    private function casoClasificacionPostAlDia(): array
    {
        $t0 = microtime(true);
        $normalizar = fn (string $uri) => preg_replace('/\{[^}]+\}/', '{id}', $uri);

        $triadas = array_flip(array_merge(
            array_map($normalizar, self::RUTAS_PROBADAS_POR_ESCRITURA),
            array_map($normalizar, array_keys(self::RUTAS_NO_SANDBOXEABLES))
        ));

        $sinTriar = [];
        $vistas = [];
        $total = 0;

        foreach (Route::getRoutes() as $route) {
            $uri = $route->uri();
            if (! str_starts_with($uri, 'api/')) continue;
            if (! in_array('POST', $route->methods(), true)) continue;

            $resto = Str::after($uri, 'api/');
            $forma = $normalizar($resto);
            if (isset($vistas[$forma])) continue;
            $vistas[$forma] = true;
            $total++;

            if (! isset($triadas[$forma])) $sinTriar[] = $resto;
        }

        $hay = count($sinTriar) > 0;
        $muestra = array_slice($sinTriar, 0, 10);
        $resto = count($sinTriar) - count($muestra);
        $triadasN = $total - count($sinTriar);

        return [
            'id'          => 'API-CLASIFICACION-POST-AL-DIA',
            'metodo'      => null,
            'titulo'      => 'CUÁNTAS RUTAS POST YA TIENEN DUEÑO: SANDBOX O "NUNCA SE EJECUTA"',
            'cubre'       => "{$triadasN}/{$total} ruta(s) POST triada(s)",
            'capa'        => 'back',
            'runner'      => 'smoke',
            'vista'       => 'routes/api.php',
            'rol'         => 'admin',
            'explicacion' => 'Backlog conocido, no una fuga: mientras queden sin triar el resultado es pendiente. Solo cuando llegue a 0 una ruta nueva sin triar debería tratarse como error.',
            'http'        => null,
            'duracion_ms' => (int) round((microtime(true) - $t0) * 1000),
            'resultado'   => $hay ? 'pendiente' : 'ok',
            'motivo'      => $hay
                ? "{$triadasN}/{$total} triadas. Sin triar (ni sandbox ni no-sandboxeable): " . implode(' · ', $muestra) . ($resto > 0 ? " · y {$resto} más" : '')
                : null,
            'asserts'     => [
                ['nombre' => 'hay rutas POST que revisar', 'ok' => $total > 0, 'detalle' => $total . ' ruta(s)'],
                ['nombre' => 'todas están en sandbox o documentadas como no-sandboxeables', 'ok' => ! $hay,
                 'detalle' => $hay ? count($sinTriar) . ' sin triar' : null],
            ],
        ];
    }

    private function consumir(array $ruta, object $empresa, string $plano): array
    {
        $request = Request::create('/' . ltrim($ruta['url'], '/'), 'GET');
        $request->headers->set('Authorization', 'Bearer ' . $plano);
        $request->headers->set('X-Tenant-Slug', (string) $empresa->slug);
        $request->headers->set('Accept', 'application/json');
        $request->headers->set('X-QA-Smoke', '1');

        $t0 = microtime(true);
        $http = 0;
        $error = null;

        try {
            $response = app(Kernel::class)->handle($request);
            $http = $response->getStatusCode();
            // No se lee el cuerpo: solo interesa el estado, y algunos servicios
            // devuelven binarios o exportaciones grandes.
        } catch (\Throwable $e) {
            $http = 500;
            $error = $e->getMessage();
        }

        $ms = (int) round((microtime(true) - $t0) * 1000);
        $esError = $http === 0 || $http >= 500;

        return [
            'id'          => $this->id($ruta['uri']),
            'titulo'      => strtoupper($ruta['uri']),
            'metodo'      => 'GET',
            'cubre'       => 'HTTP ' . $http,
            'capa'        => 'back',
            'runner'      => 'smoke',
            'vista'       => $ruta['uri'],
            'rol'         => 'admin',
            'explicacion' => $ruta['accion'],
            'http'        => $http,
            'duracion_ms' => $ms,
            'resultado'   => $esError ? 'error' : 'ok',
            'motivo'      => $esError ? ($error ?: $this->motivoHttp($http)) : null,
            'asserts'     => [
                ['nombre' => 'el servicio responde', 'ok' => $http !== 0, 'detalle' => 'HTTP ' . $http],
                ['nombre' => 'sin error de servidor', 'ok' => ! $esError, 'detalle' => $esError ? 'HTTP ' . $http : null],
            ],
        ];
    }

    private function noConsumido(array $ruta, ?string $motivo = null): array
    {
        return [
            'id'          => $this->id($ruta['uri']),
            'titulo'      => strtoupper($ruta['uri']),
            'metodo'      => 'GET',
            'cubre'       => '—',
            'capa'        => 'back',
            'runner'      => 'smoke',
            'vista'       => $ruta['uri'],
            'rol'         => 'admin',
            'explicacion' => $ruta['accion'],
            'http'        => null,
            'duracion_ms' => null,
            'resultado'   => 'pendiente',
            'motivo'      => $motivo ?: ($ruta['motivo'] ?? 'No consumido.'),
            'asserts'     => [],
        ];
    }

    // ════════════════════════════════════════════════════════════════════════
    //  Reporte
    // ════════════════════════════════════════════════════════════════════════

    private function armar(object $empresa, array $casos): array
    {
        $porModulo = [];
        foreach ($casos as $caso) {
            $resto = Str::after($caso['vista'], 'api/');
            $seg = explode('/', $resto)[0] ?: 'general';
            $porModulo[$seg][] = $caso;
        }
        ksort($porModulo);

        $modulos = [];
        foreach ($porModulo as $seg => $lista) {
            $cuenta = fn ($r) => count(array_filter($lista, fn ($c) => $c['resultado'] === $r));
            $modulos[] = [
                'id'      => $seg,
                'label'   => ucfirst($seg),
                'icono'   => self::ICONOS[$seg] ?? '🔌',
                'casos'   => $lista,
                'resumen' => [
                    'total'     => count($lista),
                    'ok'        => $cuenta('ok'),
                    'falla'     => 0,
                    'error'     => $cuenta('error'),
                    'pendiente' => $cuenta('pendiente'),
                ],
            ];
        }

        $cuenta = fn ($r) => count(array_filter($casos, fn ($c) => $c['resultado'] === $r));
        $porHttp = ['2xx' => 0, '3xx' => 0, '4xx' => 0, '5xx' => 0];
        foreach ($casos as $c) {
            $h = $c['http'];
            if (! $h) continue;
            $clave = $h < 300 ? '2xx' : ($h < 400 ? '3xx' : ($h < 500 ? '4xx' : '5xx'));
            $porHttp[$clave]++;
        }

        return [
            'ok'        => true,
            'version'   => self::VERSION,
            'fuente'    => 'consumo de servicios /api/**',
            'motor'     => 'X-SuperAdmin-Key',
            'generado'  => now()->toIso8601String(),
            'host'      => gethostname() ?: null,
            'empresa'   => [
                'id'    => $empresa->id,
                'slug'  => $empresa->slug,
                'nombre'=> $empresa->nombre_comercial ?? $empresa->razon_social ?? null,
            ],
            'resumen'   => [
                'total'     => count($casos),
                'ok'        => $cuenta('ok'),
                'falla'     => 0,
                'error'     => $cuenta('error'),
                'pendiente' => $cuenta('pendiente'),
            ],
            'http'      => $porHttp,
            'modulos'   => $modulos,
            'nota'      => 'Rutas con parámetros consumidas con un valor de prueba. Un servicio PENDIENTE no se consumió (acción, consulta externa o presupuesto); nunca se pinta como correcto.',
        ];
    }

    private function fallo(string $motivo, array $extra = []): array
    {
        return array_merge([
            'ok'      => false,
            'version' => self::VERSION,
            'motivo'  => $motivo,
            'resumen' => ['total' => 0, 'ok' => 0, 'falla' => 0, 'error' => 0, 'pendiente' => 0],
            'modulos' => [],
        ], $extra);
    }

    private function guardar(array $reporte): void
    {
        $ruta = $this->rutaArchivo();
        $dir  = dirname($ruta);
        if (! is_dir($dir)) @mkdir($dir, 0775, true);
        @file_put_contents($ruta, json_encode($reporte, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE));
    }

    private function rutaArchivo(): string
    {
        return storage_path('app/qa/servicios.json');
    }

    // ════════════════════════════════════════════════════════════════════════
    //  Progreso en vivo (lo lee el modal del panel mientras el POST corre)
    // ════════════════════════════════════════════════════════════════════════

    /** Último progreso guardado, o null si nunca se corrió. */
    public function progreso(): ?array
    {
        $ruta = $this->rutaProgreso();
        if (! is_readable($ruta)) return null;
        $json = json_decode((string) file_get_contents($ruta), true);
        return is_array($json) ? $json : null;
    }

    private function guardarProgreso(array $datos): void
    {
        $ruta = $this->rutaProgreso();
        $dir  = dirname($ruta);
        if (! is_dir($dir)) @mkdir($dir, 0775, true);
        // Sin pretty-print: se reescribe por ruta (cientos de veces) y nadie lo
        // lee a ojo. El modal solo necesita hechos/total/estado.
        @file_put_contents($ruta, json_encode($datos, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE));
    }

    private function rutaProgreso(): string
    {
        return storage_path('app/qa/progreso.json');
    }

    private function falloConProgreso(string $motivo): array
    {
        $this->guardarProgreso(['corriendo' => false, 'total' => 0, 'hechos' => 0, 'motivo' => $motivo, 'fin' => now()->toIso8601String()]);
        return $this->fallo($motivo);
    }

    /**
     * Envía el aviso de la corrida si la opción `avisar` lo pide.
     *
     * 'manual' = avisa siempre (el botón del panel); 'cron' = solo si falla.
     * Cualquier otro valor (o ausente) no avisa: así la vía de la clave maestra
     * no manda mensajes que nadie pidió.
     */
    private function avisar(array $opciones, object $empresa, array $reporte): void
    {
        $origen = $opciones['avisar'] ?? null;
        if (! in_array($origen, ['manual', 'cron'], true)) return;

        try {
            AvisoQa::notificar((int) $empresa->id, $reporte, $origen);
        } catch (\Throwable $e) {
            // El aviso es accesorio: nunca puede tumbar una corrida ya hecha.
            Log::warning('QA: aviso no enviado: ' . $e->getMessage());
        }
    }

    // ════════════════════════════════════════════════════════════════════════
    //  Empresa, admin y token
    // ════════════════════════════════════════════════════════════════════════

    private function empresa(array $opciones): ?object
    {
        if (! Schema::hasTable('companies')) return null;

        $slug = $opciones['slug'] ?? env('DEFAULT_TENANT_SLUG');
        if ($slug) {
            $c = DB::table('companies')->where('slug', strtolower(trim((string) $slug)))->where('is_active', true)->first();
            if ($c) return $c;
        }
        if (! empty($opciones['company_id'])) {
            $c = DB::table('companies')->where('id', (int) $opciones['company_id'])->where('is_active', true)->first();
            if ($c) return $c;
        }
        return DB::table('companies')->where('is_active', true)->orderBy('id')->first();
    }

    private function admin(object $empresa): ?User
    {
        $base = User::where('company_id', $empresa->id)->where('is_active', true);
        return (clone $base)->where('role', 'admin')->orderBy('id')->first()
            ?: (clone $base)->orderBy('id')->first();
    }

    /** Devuelve [id, plano]. El llamador DEBE borrar la fila al terminar. */
    private function tokenTemporal(object $empresa, User $admin): array
    {
        $plano = Str::random(80);
        $id    = hash('sha256', $plano);

        $datos = [
            'id'         => $id,
            'user_id'    => $admin->id,
            'client_id'  => 'qa-smoke',
            'name'       => 'QA smoke (transitorio)',
            'scopes'     => json_encode(['*']),
            'revoked'    => false,
            'expires_at' => now()->addMinutes(5),
            'last_used_at' => now(),
        ];
        if (Schema::hasColumn('oauth_access_tokens', 'company_id')) {
            $datos['company_id'] = $empresa->id;
        }
        OAuthAccessToken::create($datos);

        return [$id, $plano];
    }

    // ════════════════════════════════════════════════════════════════════════

    private function id(string $uri): string
    {
        return 'SMOKE-' . strtoupper(preg_replace('/[^A-Za-z0-9]+/', '-', $uri));
    }

    private function motivoHttp(int $http): string
    {
        return match (true) {
            $http === 0   => 'La ruta no llegó a responder.',
            $http === 401 => 'Sesión rechazada (401).',
            $http === 403 => 'El servicio protegió el recurso (403).',
            $http === 404 => 'La ruta no existe para esta empresa (404).',
            $http === 422 => 'El servicio pide datos que el smoke no tiene (422).',
            $http >= 500  => 'El servicio respondió con error de servidor.',
            default       => 'HTTP ' . $http,
        };
    }
}
