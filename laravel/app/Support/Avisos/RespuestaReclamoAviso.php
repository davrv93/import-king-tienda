<?php
namespace App\Support\Avisos;

use App\Support\ComplaintBook;
use App\Support\WhatsApp;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Aviso al consumidor de que su reclamo (o queja) ya fue respondido.
 *
 * ES EL ÚNICO DEL GRUPO CON CONSENTIMIENTO EXPRESO, y eso no es un detalle
 * legal: es lo que lo hace legítimo. Los otros cuatro escriben a alguien cuyo
 * teléfono llegó al sistema de rebote —lo dictó en el mostrador para una
 * boleta, lo dejó al abrir un fiado—. Aquí el consumidor llenó ÉL MISMO el
 * formulario del Libro de Reclamaciones en su celular, escribió su número en
 * el campo «teléfono» del propio formato y está esperando una respuesta que la
 * norma obliga a dar en 15 días hábiles (ver App\Support\ComplaintBook). Un
 * WhatsApp diciéndole que ya la tiene es exactamente el mensaje que pidió.
 *
 * COMPLEMENTA AL CORREO, NO LO REEMPLAZA. `ComplaintBookController@respond` ya
 * manda la respuesta completa por correo con el formato de Indecopi. Este
 * aviso NO repite el texto de la respuesta por WhatsApp: una respuesta formal
 * en un chat se lee mal, se reenvía fuera de contexto y no deja constancia con
 * el formato que la norma pide. Solo avisa que está lista y con qué número de
 * hoja. Y existe porque mucha gente deja el correo en blanco o no lo revisa:
 * sin este aviso, la botica responde en plazo y el consumidor se entera tarde
 * — que a efectos prácticos es no haber respondido.
 */
class RespuestaReclamoAviso implements Aviso
{
    /**
     * Tope duro por empresa y corrida. Una botica no responde veinte reclamos
     * al día; si el número apareciera alto es que algo se está reprocesando, y
     * ahí el tope evita que un error de datos se convierta en una tanda.
     */
    private const TOPE = 20;

    /**
     * Ventana desde que se respondió. El aviso tiene sentido caliente: pasada
     * una semana el consumidor ya lo supo por otro lado, o ya reclamó de nuevo.
     */
    private const DIAS_RECIENTE = 7;

    /** Salida obligatoria: es lo que evita el reporte. */
    private const SALIDA = "\n\nSi no deseas recibir estos mensajes, responde BAJA.";

    public static function clave(): string { return 'respuesta_reclamo'; }
    public static function titulo(): string { return 'Aviso de respuesta al Libro de Reclamaciones'; }

    public static function descripcion(): string
    {
        return 'Al consumidor que presentó un reclamo o queja, en cuanto la botica registra su respuesta. '
            . 'Va al teléfono que él mismo dejó en el formato.';
    }

    public static function publico(): string { return 'cliente'; }

    /** APAGADO como todos los que escriben a terceros: lo enciende el dueño. */
    public static function porDefecto(): bool { return false; }

    public static function frecuencia(): string { return 'evento'; }

    public static function mensajes(int $companyId, bool $ejemplo = false): array
    {
        try {
            $co = self::empresa($companyId);
            if (! $co) return [];
            $marca = self::marca($co);

            // Sin la tabla del Libro no hay nada que avisar, y conviene decirlo
            // con esas palabras: «no hay reclamos respondidos» y «el Libro no
            // está migrado» se arreglan de formas muy distintas.
            if (! Schema::hasTable('complaint_book')) {
                if (! $ejemplo) return [];
                $destino = WhatsApp::destino($companyId);
                if (! $destino) return [];
                return [[
                    'numero' => $destino,
                    'texto'  => "Prueba de {$marca}: el Libro de Reclamaciones digital todavía no está instalado "
                        . "en esta instancia (falta la tabla complaint_book), así que este aviso no tiene de dónde "
                        . "sacar nada. El canal de WhatsApp sí funciona: este mensaje llegó.",
                ]];
            }

            $filas = self::respondidos($companyId);

            $out = [];
            foreach ($filas as $f) {
                if (count($out) >= self::TOPE) break;

                $numero = WhatsApp::normalizar($f->consumer_phone ?? null);
                if (! $numero) continue;   // muchos dejan un fijo o el campo a medias

                // La hoja de reclamación NO tiene customer_id: quien reclama no
                // es necesariamente un cliente registrado. Pero si ese mismo
                // número está en la ficha de un cliente que pidió la baja, la
                // baja vale igual — se pidió para ese teléfono, no para una
                // tabla. Se busca por los últimos 9 dígitos, que es lo único
                // que no cambia entre «+51 999…», «999-…» y «999…».
                if (! self::permiteWhatsApp($companyId, $numero)) continue;

                $out[] = [
                    'numero' => $numero,
                    'texto'  => self::texto(
                        self::nombrePila($f->consumer_name ?? ''),
                        $marca,
                        (string) ($f->kind ?? 'reclamo'),
                        (string) ($f->number ?? ''),
                        $f->created_at ?? null
                    ),
                    // Se avisa UNA vez por hoja. Ventana larga para que un
                    // reintento de la cola días después no lo repita.
                    'dedupe'       => 'respuesta_reclamo:h' . (int) $f->id,
                    'dedupe_horas' => 24 * 60,
                ];
            }

            if (! $ejemplo) return $out;

            // ── Modo ejemplo: contenido real, destinatario el dueño ─────────
            $destino = WhatsApp::destino($companyId);
            if (! $destino) return [];

            if (! $out) {
                return [[
                    'numero' => $destino,
                    'texto'  => "Prueba de {$marca}: no hay reclamos respondidos en los últimos "
                        . self::DIAS_RECIENTE . " días con un celular válido en la hoja, así que este aviso no "
                        . "habría enviado nada. El canal de WhatsApp sí funciona: este mensaje llegó.",
                ]];
            }

            return [['numero' => $destino, 'texto' => $out[0]['texto']]];
        } catch (\Throwable $e) {
            return [];
        }
    }

    /** Hojas respondidas hace poco, con teléfono declarado por el consumidor. */
    private static function respondidos(int $companyId): array
    {
        if (! Schema::hasTable('complaint_book')) return [];
        foreach (['company_id', 'status', 'responded_at', 'consumer_phone', 'consumer_name', 'number', 'kind'] as $c) {
            if (! Schema::hasColumn('complaint_book', $c)) return [];
        }

        $desde = now()->subDays(self::DIAS_RECIENTE);
        $limite = self::TOPE * 3;   // margen para teléfonos inválidos y bajas

        // DB::table() no aplica el scope de Eloquent y aquí hay datos de una
        // persona identificada reclamando: el company_id va explícito.
        try {
            return DB::table('complaint_book')
                ->where('company_id', $companyId)
                ->where('status', 'respondido')
                ->whereNotNull('responded_at')
                ->where('responded_at', '>=', $desde)
                ->whereRaw("COALESCE(NULLIF(TRIM(consumer_phone), ''), '') <> ''")
                ->orderByDesc('responded_at')
                ->limit($limite)
                ->get(['id', 'number', 'kind', 'consumer_name', 'consumer_phone', 'created_at'])
                ->all();
        } catch (\Throwable $e) {
            return [];
        }
    }

    /**
     * ¿Ese número pidió la baja alguna vez? Si el teléfono coincide con la
     * ficha de un cliente dado de baja, no se le escribe. Si no coincide con
     * nadie, no hay baja registrada y el consentimiento del propio formato
     * alcanza.
     */
    private static function permiteWhatsApp(int $companyId, string $numero): bool
    {
        if (! Schema::hasTable('customers')
            || ! Schema::hasColumn('customers', 'whatsapp_opt_out')
            || ! Schema::hasColumn('customers', 'phone')) {
            return true;
        }

        try {
            $cola = substr($numero, -9);
            $id = DB::table('customers')
                ->where('company_id', $companyId)
                ->whereRaw("regexp_replace(coalesce(phone,''), '[^0-9]', '', 'g') LIKE ?", ['%' . $cola])
                ->value('id');

            // Se delega en el mismo método que usa el resto del sistema, para
            // que la definición de «dado de baja» viva en un solo sitio.
            return $id ? Cola::clientePermiteWhatsApp((int) $id) : true;
        } catch (\Throwable $e) {
            return true;
        }
    }

    /**
     * El texto no lleva la respuesta: dice que está lista y por dónde llega
     * completa. Ver docblock — una respuesta formal en un chat se lee mal y no
     * deja la constancia con el formato que exige la norma.
     */
    private static function texto(string $nombre, string $marca, string $kind, string $numeroHoja, $registrado): string
    {
        $hola = $nombre !== '' ? "Hola {$nombre}" : 'Hola';
        $tipo = strtolower(ComplaintBook::kindLabel($kind));   // «reclamo» | «queja»
        $hoja = $numeroHoja !== '' ? " N.° {$numeroHoja}" : '';
        $fecha = $registrado ? ' que registraste el ' . date('d/m/Y', strtotime((string) $registrado)) : '';

        return "{$hola}, te escribimos de {$marca}.\n\n"
            . "Ya respondimos tu {$tipo}{$hoja}{$fecha}. La respuesta completa te llega al correo que dejaste "
            . "en el formato; si no lo ves, revisa la carpeta de no deseados o escríbenos y te la reenviamos.\n\n"
            . "Gracias por tomarte el tiempo de decírnoslo."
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
}
