<?php
namespace App\Support\Innomax;

use App\Support\WhatsApp;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Schema;
use Illuminate\Support\Facades\Storage;

/**
 * Evidencia fotográfica de una incidencia: baja el adjunto de WhatsApp y lo
 * guarda de verdad.
 *
 * QUÉ PROBLEMA RESUELVE. Hoy el bot detecta que llegó una imagen y se queda
 * con el pie de foto («Adjuntó imagen por WhatsApp: el tablero está mojado»),
 * pero el archivo nunca sale del servidor de Evolution: la tabla
 * innomax_ticket_evidencias está vacía. El técnico llega al tablero con la
 * descripción escrita y sin ver lo que el cliente vio, que es justo lo que el
 * módulo promete. Y la nota envejece sola: Evolution purga los medios de su
 * almacenamiento, así que la foto no está «en WhatsApp esperando», está
 * caducando.
 *
 * POR QUÉ NO LANZA NUNCA. Esto corre DENTRO del webhook, entre que el cliente
 * manda la foto y que se le contesta con el número de ticket. Una excepción
 * aquí no sería «se perdió la foto», sería el ticket sin crear y Evolution
 * reintentando el webhook en bucle. El orden de las pérdidas está claro:
 * perder la foto es malo, perder el ticket es peor. Todos los caminos de fallo
 * terminan en Log::warning + null.
 *
 * POR QUÉ HAY TOPES DE TAMAÑO. WhatsApp acepta videos de decenas de MB, y este
 * endpoint devuelve el archivo en base64 DENTRO de un JSON: un video de 60 MB
 * son ~80 MB de cadena que json_decode materializa en memoria, más otros 60 al
 * decodificar. Eso es el memory_limit de PHP-FPM agotado en pleno webhook — y
 * el webhook es compartido: se lleva por delante el mensaje de ese cliente y
 * el de todos los que escriban mientras tanto. El tope se comprueba DOS veces:
 * antes de pedir nada (con el fileLength que ya trae el aviso del webhook) y
 * otra vez sobre el base64 recibido, porque el primero es un dato de fuera y
 * puede venir mal o no venir.
 *
 * DÓNDE SE GUARDA. Mismo patrón que el resto del sistema
 * (InventoryAdvancedController@uploadAttachment, ReceiptsController): MinIO
 * (disco `s3`) con caída a `local`, y en la tabla va la RUTA, jamás el binario.
 * La columna `disco` recuerda cuál de los dos ganó.
 */
class Evidencia
{
    private const TABLA         = 'innomax_ticket_evidencias';
    private const TABLA_TICKETS = 'innomax_tickets';

    /** Corte de la llamada a Evolution: descargar un medio tarda más que un texto. */
    private const TIMEOUT = 25;

    /**
     * Techo por tipo, en bytes. Una foto de un tablero no pasa de 3-4 MB;
     * lo que se está frenando es el video largo, que no aporta nada que la
     * foto no diga y sí puede tumbar el proceso.
     */
    private const TOPES = [
        'imagen'     => 8388608,    //  8 MB
        'documento'  => 10485760,   // 10 MB
        'video'      => 16777216,   // 16 MB — el máximo que WhatsApp deja mandar
    ];

    /** Techo absoluto, por si el tipo no se reconoce. */
    private const TOPE_DURO = 16777216;

    /**
     * Lista blanca mime → [tipo del catálogo, extensión].
     *
     * Es lista blanca y no lista negra a propósito: lo que llega es un archivo
     * de un desconocido que acaba guardado en el almacén de la empresa y que
     * algún día se servirá por HTTP. Aceptar «todo menos lo que se me ocurra
     * prohibir» es cómo se acaba sirviendo un .html o un .svg desde el propio
     * dominio.
     */
    private const MIMES = [
        'image/jpeg'      => ['imagen', 'jpg'],
        'image/pjpeg'     => ['imagen', 'jpg'],
        'image/png'       => ['imagen', 'png'],
        'image/webp'      => ['imagen', 'webp'],
        'image/gif'       => ['imagen', 'gif'],
        'image/heic'      => ['imagen', 'heic'],
        'video/mp4'       => ['video', 'mp4'],
        'video/3gpp'      => ['video', '3gp'],
        'video/quicktime' => ['video', 'mov'],
        'application/pdf' => ['documento', 'pdf'],
    ];

    /**
     * Descarga el adjunto de un mensaje de WhatsApp y lo cuelga del ticket.
     *
     * @param  int    $ticketId   Ticket ya creado al que se engancha la evidencia.
     * @param  string $instancia  Instancia de Evolution que recibió el mensaje.
     * @param  string $waId       Id del mensaje en WhatsApp (data.key.id del webhook).
     * @param  array  $datos      Lo que ya sabe el llamador, todo opcional:
     *                            'tipo' (imagen|video|documento), 'mime',
     *                            'tamano' (fileLength del webhook, en bytes),
     *                            'descripcion' (pie de foto), 'company_id'.
     * @return int|null           Id de la fila creada, o null si no se guardó nada.
     */
    public static function desdeWhatsApp(int $ticketId, string $instancia, string $waId, array $datos = []): ?int
    {
        try {
            $instancia = trim($instancia);
            $waId      = trim($waId);

            // Se despliega por partes y en siete sitios: la tabla puede no
            // estar todavía, y eso no es un error, es un entorno sin migrar.
            if (! Schema::hasTable(self::TABLA)) return null;
            if ($ticketId <= 0 || $waId === '' || $instancia === '') return null;
            if (! WhatsApp::configurado()) return null;

            // El ticket tiene que existir. La tabla de evidencias NO lleva
            // company_id (cuelga del ticket), así que una fila apuntando a un
            // ticket inexistente es un archivo huérfano que ninguna consulta
            // vuelve a encontrar ni a borrar.
            if (! self::ticketValido($ticketId, isset($datos['company_id']) ? (int) $datos['company_id'] : null)) {
                Log::warning("Innomax Evidencia: ticket {$ticketId} no existe (o es de otra empresa); no se adjunta nada.");
                return null;
            }

            // Evolution reintenta el webhook cuando el backend tarda. Si esta
            // foto ya está, se devuelve la que hay en vez de bajarla otra vez.
            $ya = DB::table(self::TABLA)->where('ticket_id', $ticketId)->where('wa_id', $waId)->value('id');
            if ($ya) return (int) $ya;

            $tipo = self::tipoDeclarado($datos['tipo'] ?? null);

            // El bot ya le dice al cliente que no sabe escuchar audios; bajarlos
            // sería guardar archivos que nadie va a abrir.
            if ($tipo === 'audio') return null;

            // PRIMER FRENO, el que de verdad protege: se decide con el tamaño
            // que ya venía en el aviso del webhook, ANTES de pedir el archivo.
            $tope    = self::TOPES[$tipo] ?? self::TOPE_DURO;
            $anuncio = (int) ($datos['tamano'] ?? 0);
            if ($anuncio > $tope) {
                Log::info("Innomax Evidencia: adjunto de {$anuncio} bytes descartado (tope {$tope}) en el ticket {$ticketId}.");
                return null;
            }

            $medio = self::bajarDeEvolution($instancia, $waId);
            if (! $medio) return null;

            $mime = self::limpiarMime($medio['mime'] ?: (string) ($datos['mime'] ?? ''));
            if (! isset(self::MIMES[$mime])) {
                Log::info("Innomax Evidencia: tipo «{$mime}» no admitido en el ticket {$ticketId}.");
                return null;
            }
            [$tipoFinal, $ext] = self::MIMES[$mime];

            // SEGUNDO FRENO, ya sobre lo recibido: el tamaño anunciado es un
            // dato de fuera y puede venir a cero o mentir. Se mide el base64
            // antes de decodificar (4 caracteres = 3 bytes) para no duplicar
            // en memoria algo que igual se va a tirar.
            $tope = self::TOPES[$tipoFinal] ?? self::TOPE_DURO;
            if ((int) (strlen($medio['base64']) * 3 / 4) > $tope) {
                Log::info("Innomax Evidencia: adjunto recibido excede el tope ({$tope} bytes) en el ticket {$ticketId}.");
                return null;
            }

            $binario = base64_decode($medio['base64'], true);
            if ($binario === false || $binario === '') {
                Log::warning("Innomax Evidencia: base64 ilegible para el mensaje {$waId}.");
                return null;
            }
            if (strlen($binario) > $tope) return null;

            return self::guardar($ticketId, $binario, $mime, [
                'tipo'        => $tipoFinal,
                'extension'   => $ext,
                'descripcion' => $datos['descripcion'] ?? null,
                'wa_id'       => $waId,
            ]);
        } catch (\Throwable $e) {
            // Fin de la línea: aquí muere cualquier fallo. El ticket ya está
            // creado y el cliente ya tiene su número; nada de esto sube.
            Log::warning("Innomax Evidencia: no se pudo adjuntar el medio {$waId} al ticket {$ticketId}: " . $e->getMessage());
            return null;
        }
    }

    /**
     * Guarda un binario ya validado y registra la fila. Devuelve el id o null.
     *
     * Es público porque la subida desde el panel web tiene exactamente el mismo
     * final —almacenar y registrar— y duplicarlo garantizaría que un día las
     * dos rutas guarden en carpetas distintas.
     *
     * @param array $opciones  'tipo', 'extension', 'descripcion', 'wa_id'.
     */
    public static function guardar(int $ticketId, string $binario, string $mime, array $opciones = []): ?int
    {
        try {
            if (! Schema::hasTable(self::TABLA) || $ticketId <= 0 || $binario === '') return null;

            $tipo = self::tipoDeclarado($opciones['tipo'] ?? null) ?: 'documento';
            $ext  = preg_replace('/[^a-z0-9]/', '', strtolower((string) ($opciones['extension'] ?? ''))) ?: 'bin';

            // Carpeta por año/mes, igual que el resto de adjuntos del sistema:
            // un solo directorio con todas las evidencias de todas las empresas
            // se vuelve inmanejable al primer año. El nombre es aleatorio y no
            // el original del cliente: nunca se construye una ruta con texto
            // que mandó un desconocido.
            $ruta = 'innomax/evidencias/' . date('Y/m') . '/t' . $ticketId . '-' . bin2hex(random_bytes(8)) . '.' . $ext;

            $disco = self::almacenar($ruta, $binario);
            if (! $disco) {
                Log::warning("Innomax Evidencia: ningún disco aceptó el archivo del ticket {$ticketId}.");
                return null;
            }

            $fila = [
                'ticket_id'   => $ticketId,
                'tipo'        => $tipo,
                'ruta'        => mb_substr($ruta, 0, 500),
                'mime'        => mb_substr($mime, 0, 120),
                'tamano'      => strlen($binario),
                'descripcion' => self::recorte($opciones['descripcion'] ?? null, 255),
                'wa_id'       => self::recorte($opciones['wa_id'] ?? null, 120),
                'created_at'  => now(),
                'updated_at'  => now(),
            ];
            // La columna `disco` llegó en una migración posterior a la tabla:
            // sin esta guarda, un entorno a medio migrar rompería el INSERT.
            if (Schema::hasColumn(self::TABLA, 'disco')) $fila['disco'] = $disco;

            return (int) DB::table(self::TABLA)->insertGetId($fila);
        } catch (\Throwable $e) {
            Log::warning("Innomax Evidencia: fallo registrando la evidencia del ticket {$ticketId}: " . $e->getMessage());
            return null;
        }
    }

    // ─────────────────────────────────────────────────────────────────────────

    /**
     * Pide el archivo a Evolution. Devuelve ['base64' => …, 'mime' => …] o null.
     *
     * Va por WhatsApp::llamar para que la clave de la API no salga de esa clase
     * —y para no acabar copiando aquí el header `apikey` y algún día
     * imprimiéndolo en un log de depuración—. El base64 NUNCA se registra.
     */
    private static function bajarDeEvolution(string $instancia, string $waId): ?array
    {
        // Toda la diferencia entre motores —incluido que evolution-go no acepta
        // el id del mensaje sino el mensaje crudo— vive en
        // WhatsApp::bajarMedia(). Aquí queda solo el log de este módulo.
        $medio = WhatsApp::bajarMedia($instancia, $waId);

        if ($medio === null) {
            Log::warning("Innomax Evidencia: Evolution no entregó el medio {$waId} (o no traía el archivo).");
            return null;
        }

        return [
            'base64' => trim($medio['base64']),
            'mime'   => (string) $medio['mime'],
        ];
    }

    /**
     * Escribe en MinIO y, si no responde, en el disco local.
     *
     * La caída a `local` existe porque MinIO es una dependencia externa que se
     * cae sola (y en este proyecto se ha caído): sin ella, un almacén con
     * problemas convierte cada foto en un archivo perdido. Devuelve el nombre
     * del disco que aceptó, o null si ninguno.
     */
    private static function almacenar(string $ruta, string $binario): ?string
    {
        foreach (['s3', 'local'] as $disco) {
            try {
                if (Storage::disk($disco)->put($ruta, $binario)) return $disco;
            } catch (\Throwable $e) {
                // Disco no disponible: se prueba el siguiente. El detalle solo
                // importa si fallan los dos, y eso ya lo cuenta quien llama.
            }
        }
        return null;
    }

    /** ¿Existe el ticket? Y si se sabe la empresa, ¿es suya? */
    private static function ticketValido(int $ticketId, ?int $companyId): bool
    {
        if (! Schema::hasTable(self::TABLA_TICKETS)) return false;

        $q = DB::table(self::TABLA_TICKETS)->where('id', $ticketId);

        // DB::table() no aplica el scope de tenant: el company_id va a mano.
        // Sin él, un id equivocado colgaría la foto de un cliente del ticket
        // de otra empresa, y la tabla de evidencias no tiene forma de notarlo.
        if ($companyId) $q->where('company_id', $companyId);

        return $q->exists();
    }

    /** Normaliza el tipo declarado al vocabulario de la tabla. */
    private static function tipoDeclarado($tipo): ?string
    {
        $t = strtolower(trim((string) $tipo));
        return in_array($t, ['imagen', 'video', 'audio', 'documento'], true) ? $t : null;
    }

    /** «video/mp4; codecs=avc1» → «video/mp4». */
    private static function limpiarMime(string $mime): string
    {
        return strtolower(trim(explode(';', $mime)[0]));
    }

    private static function recorte($texto, int $max): ?string
    {
        $t = trim((string) ($texto ?? ''));
        return $t !== '' ? mb_substr($t, 0, $max) : null;
    }
}
