<?php
namespace App\Support\Botica\Bot;

use App\Support\GlobalSetting;

final class MenuLibre
{
    public static function de(int $cid): array
    {
        $r = json_decode((string) GlobalSetting::get("bot_ik.c{$cid}.menu"), true);
        return is_array($r) ? array_slice(array_values($r), 0, 4) : [];
    }

    public static function guardar(int $cid, array $items): array
    {
        if (count($items) > 4) throw new \InvalidArgumentException('Puedes agregar hasta cuatro opciones (6–9).');
        $out = [];
        foreach ($items as $i => $x) {
            if (! is_array($x)) throw new \InvalidArgumentException('Opción no válida.');
            $et = trim((string) ($x['etiqueta'] ?? ''));
            if ($et === '' || mb_strlen($et) > 24) throw new \InvalidArgumentException('La etiqueta necesita entre 1 y 24 caracteres.');
            $tipo = $x['tipo'] ?? '';
            $destino = $x['destino'] ?? '';
            $valido = match ($tipo) {
                'flujo' => Flujos::activo($cid, (string) $destino) !== null,
                'pregunta' => Preguntas::activa($cid, (int) $destino) !== null,
                'documento' => Documentos::apertura($cid, (int) $destino) !== null,
                'evidencia' => Guion::activo($cid, Guion::EVIDENCIA) !== null,
                'asesor' => true,
                'texto' => trim((string) $destino) !== '' && mb_strlen((string) $destino) <= 1000 && ! Verificador::verificar((string) $destino, Verificador::permitido($cid, [], (string) $destino)),
                default => false,
            };
            if (! $valido) throw new \InvalidArgumentException('El destino de la opción ' . ($i + 6) . ' no está disponible o rompe una regla.');
            $out[] = ['etiqueta' => $et, 'tipo' => $tipo, 'destino' => (string) $destino];
        }
        GlobalSetting::set("bot_ik.c{$cid}.menu", json_encode($out, JSON_UNESCAPED_UNICODE));
        return $out;
    }

    public static function opciones(int $cid): array
    {
        $out = [];
        foreach (self::de($cid) as $i => $x) $out[] = ['id' => 'ik:libre' . ($i + 6), 'titulo' => $x['etiqueta']];
        return $out;
    }
}
