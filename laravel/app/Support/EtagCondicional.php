<?php

namespace App\Support;

use Illuminate\Http\Request;
use Symfony\Component\HttpFoundation\Response;

/**
 * ETag + 304 Not Modified para GET JSON (plan de rendimiento, F2).
 *
 * DOS maneras de sacar la etiqueta, y no son intercambiables:
 *
 *  · FIRMA (`responder()`): el controlador calcula ANTES de armar el JSON una
 *    huella barata de todo lo que decide la respuesta —empresa, sucursal, rol,
 *    parámetros y el estado de las tablas (ver FirmaCatalogo)—. Si coincide con
 *    `If-None-Match`, 304 sin ejecutar la consulta pesada: ahorra red Y CPU.
 *    Exige que la firma cubra TODO lo que cambia el cuerpo; lo que se le escape
 *    deja al navegador con una copia vieja sin avisar. Por eso solo la usan
 *    /products y /customers, con pruebas que la mueven desde cada escritura.
 *
 *  · HASH DEL CUERPO (middleware `EtagCondicional`): para el resto de GET. El
 *    cuerpo se arma igual y solo se ahorra la red. Nunca se equivoca: dos
 *    cuerpos con el mismo hash son el mismo cuerpo.
 *
 * Las etiquetas son DÉBILES (`W/"…"`) a propósito: el nginx del borde y el del
 * contenedor comprimen con gzip, y nginx convierte cualquier ETag fuerte en
 * débil al comprimir. El navegador devuelve entonces `If-None-Match: W/"…"` y
 * la comparación estricta de antes (`=== '"md5"'`) no coincidía NUNCA: en
 * producción /products no dio un solo 304 aunque mandaba ETag (verificado con
 * /api/public/company el 26-09-2026: sale `ETag: W/"…"` por el borde).
 *
 * `Cache-Control: private, no-cache`: el navegador guarda la copia pero la
 * revalida SIEMPRE (fetch() manda If-None-Match solo y entrega el 304 como un
 * 200 con el cuerpo guardado); `private` impide que un proxy compartido la
 * sirva a otro usuario.
 */
final class EtagCondicional
{
    public const CACHE_CONTROL = 'private, no-cache';

    /** `W/"<prefijo>-<32 hex>"` a partir de las piezas de la firma. */
    public static function etiqueta(string $prefijo, array $piezas): string
    {
        $plano = json_encode($piezas, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);

        return 'W/"' . $prefijo . '-' . substr(hash('sha256', (string) $plano), 0, 32) . '"';
    }

    /**
     * ¿El cliente ya tiene esta versión? Comparación DÉBIL (RFC 9110 §13.1.2):
     * se ignora el `W/` de ambos lados. Acepta listas (`"a", W/"b"`) y `*`.
     */
    public static function coincide(Request $request, string $etag): bool
    {
        $enviado = trim((string) $request->headers->get('If-None-Match', ''));
        if ($enviado === '') {
            return false;
        }
        if ($enviado === '*') {
            return true;
        }
        $propia = self::opaca($etag);
        foreach (explode(',', $enviado) as $candidata) {
            if (self::opaca($candidata) === $propia) {
                return true;
            }
        }

        return false;
    }

    /**
     * 304 si el cliente ya tiene `$etag`; si no, construye la respuesta con
     * `$construir()` y le pone la etiqueta. `$construir` puede devolver una
     * Response o cualquier cosa serializable como JSON. Una respuesta que no
     * sea 200 sale sin ETag (un error no se cachea ni se ratifica).
     */
    public static function responder(Request $request, string $etag, callable $construir): Response
    {
        if (self::coincide($request, $etag)) {
            return self::noModificado($etag);
        }
        $respuesta = $construir();
        if (! $respuesta instanceof Response) {
            $respuesta = response()->json($respuesta);
        }
        if ($respuesta->getStatusCode() === 200) {
            $respuesta->headers->set('ETag', $etag);
            $respuesta->headers->set('Cache-Control', self::CACHE_CONTROL);
        }

        return $respuesta;
    }

    /**
     * JSON con etiqueta por HASH DEL CUERPO pero SIN sus sellos de tiempo.
     *
     * Los reportes llevan `generated_at` (la hora en que se armó la respuesta):
     * cambia en cada petición aunque los datos no, así que el hash del cuerpo
     * entero del middleware no daba NUNCA un 304 y cada login volvía a bajar
     * ~14 MB de reportes idénticos. Aquí el controlador nombra, una por una,
     * las claves de PRIMER NIVEL que no son datos; la huella se toma del
     * cuerpo sin ellas y el cuerpo que viaja las sigue llevando, byte a byte
     * igual que `response()->json($datos)`.
     *
     * Lista explícita, nada de patrones: una clave volátil de más esconde un
     * dato real (el cliente se quedaría con la cifra vieja sin aviso). Solo
     * primer nivel: un sello anidado dentro de las filas sí es dato.
     *
     * Consecuencia a conocer: con un 304 el navegador entrega SU copia, así
     * que `generated_at` es la hora en que se armaron por primera vez esos
     * mismos datos, no «ahora». Las pantallas solo lo muestran como
     * «Generado:»; ninguna calcula con él.
     *
     * Sin re-codificar: cada valor de primer nivel se codifica UNA vez y se
     * unen a mano (`{"k":v,...}` es exactamente lo que json_encode hace con un
     * array asociativo), así un reporte de 10 MB no paga dos json_encode.
     *
     * Prefijo `v-` (no `b-`): otra entrada del hash, otra familia de etiqueta.
     *
     * @param array<string,mixed> $datos      Cuerpo, array asociativo.
     * @param list<string>        $volatiles  Claves de primer nivel que no entran en la huella.
     */
    public static function jsonEstable(Request $request, array $datos, array $volatiles): Response
    {
        $flags = 0; // el mismo que usa response()->json() por defecto
        if ($datos === [] || array_is_list($datos)) {
            // Una lista se codifica `[...]`, no `{...}`: no hay claves que quitar.
            return response()->json($datos);
        }
        $ignorar = array_flip($volatiles);
        $pares = [];
        $estables = [];
        foreach ($datos as $clave => $valor) {
            $par = json_encode((string) $clave, $flags) . ':' . json_encode($valor, $flags | JSON_THROW_ON_ERROR);
            $pares[] = $par;
            if (! isset($ignorar[$clave])) {
                $estables[] = $par;
            }
        }
        $etag = 'W/"v-' . md5('{' . implode(',', $estables) . '}') . '"';
        if (self::coincide($request, $etag)) {
            return self::noModificado($etag);
        }

        return new \Illuminate\Http\JsonResponse('{' . implode(',', $pares) . '}', 200, [
            'ETag'          => $etag,
            'Cache-Control' => self::CACHE_CONTROL,
        ], $flags, true);
    }

    public static function noModificado(string $etag): Response
    {
        return response('', 304, [
            'ETag'          => $etag,
            'Cache-Control' => self::CACHE_CONTROL,
        ]);
    }

    private static function opaca(string $etag): string
    {
        $etag = trim($etag);
        if (strncmp($etag, 'W/', 2) === 0) {
            $etag = substr($etag, 2);
        }

        return trim($etag);
    }
}
