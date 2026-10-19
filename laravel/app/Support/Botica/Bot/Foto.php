<?php

namespace App\Support\Botica\Bot;

use App\Support\WhatsApp;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Storage;

/**
 * Foto de un perfume para mandarla por WhatsApp como imagen normal (con el texto
 * debajo). WhatsApp rechaza desde este número los mensajes con botones (405), así
 * que la tarjeta del catálogo es «foto + precio + Responde P1 para pedirlo».
 * Las fotos de la tienda están en WebP: se convierten a JPEG (y se reducen a 900 px)
 * porque WhatsApp no siempre acepta WebP como imagen.
 */
class Foto
{
    /** @return array{0:?string,1:?string} [binario JPEG, error] */
    public static function jpeg(int $cid, int $productoId): array
    {
        $path = (string) (DB::table('products')->where('company_id', $cid)->where('id', $productoId)->value('image_path') ?? '');
        if ($path === '') return [null, 'el perfume no tiene foto'];
        $bin = null;
        foreach (['s3', 'local'] as $disco) {
            try {
                if (Storage::disk($disco)->exists($path)) { $bin = Storage::disk($disco)->get($path); break; }
            } catch (\Throwable $e) {
                Log::debug("Foto {$productoId} en {$disco}: " . $e->getMessage());
            }
        }
        if (! $bin) return [null, 'la foto no está en el almacén'];
        if (! function_exists('imagecreatefromstring')) return [$bin, null];   // sin GD se manda tal cual
        $im = @imagecreatefromstring($bin);
        if (! $im) return [null, 'formato de imagen no reconocido'];
        $w = imagesx($im); $h = imagesy($im);
        $max = 900;
        if (max($w, $h) > $max) {
            $k = $max / max($w, $h);
            $nuevo = imagescale($im, (int) round($w * $k), (int) round($h * $k));
            if ($nuevo) { imagedestroy($im); $im = $nuevo; }
        }
        // Fondo blanco: un PNG/WebP con transparencia saldría negro en JPEG.
        $lienzo = imagecreatetruecolor(imagesx($im), imagesy($im));
        imagefill($lienzo, 0, 0, imagecolorallocate($lienzo, 255, 255, 255));
        imagecopy($lienzo, $im, 0, 0, 0, 0, imagesx($im), imagesy($im));
        ob_start(); imagejpeg($lienzo, null, 85); $jpg = (string) ob_get_clean();
        imagedestroy($im); imagedestroy($lienzo);
        return [$jpg !== '' ? $jpg : null, $jpg !== '' ? null : 'no se pudo convertir a JPEG'];
    }

    /** Manda la foto con su texto. @return array{0:bool,1:?string} */
    public static function enviar(int $cid, string $numero, int $productoId, string $caption): array
    {
        [$jpg, $err] = self::jpeg($cid, $productoId);
        if ($jpg === null) return [false, $err];
        return WhatsApp::enviarArchivo($cid, $numero, $jpg, 'perfume-' . $productoId . '.jpg', $caption, 'image/jpeg', 'image');
    }
}
