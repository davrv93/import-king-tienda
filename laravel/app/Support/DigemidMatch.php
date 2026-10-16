<?php

namespace App\Support;

/**
 * ¿El producto de un retiro/alerta de DIGEMID y el de mi catálogo son EL MISMO?
 *
 * POR QUÉ ESTO EXISTE. El cruce se hacía en dos sitios —el aviso de WhatsApp y
 * el bloqueo del POS— y en los dos solo por NÚMERO DE LOTE. Los números de lote
 * no son únicos entre laboratorios, así que el 2026-08-27 en Botica Lima los
 * tres retiros «detectados» eran falsos: LIDENART casaba con un ketorolaco, y
 * MULTIXIDINA y DECORTEN con una clindamicina. Se avisó de retirar productos
 * sanos y el POS bloqueó 47 unidades vendibles.
 *
 * El criterio vive aquí y no duplicado en cada sitio porque dos copias de una
 * regla acaban divergiendo, y entonces el WhatsApp dice una cosa y el mostrador
 * hace otra. Es el mismo motivo por el que se unificó el criterio de pendientes
 * de SUNAT.
 *
 * DOS VÍAS, en orden de fiabilidad:
 *
 *   1. REGISTRO SANITARIO. Los 145 retiros ingestados lo traen y el 24 % de los
 *      productos del catálogo lo tiene cargado. Se compara normalizado porque
 *      los formatos difieren solo en el guion: DIGEMID escribe «EN05412» y el
 *      catálogo «EN-05169». Si AMBOS lo tienen, manda y no se mira nada más:
 *      dos registros distintos son dos productos distintos.
 *
 *   2. NOMBRE DE MARCA, cuando a alguno de los dos le falta el registro. Las
 *      marcas son distintivas —LIDENART, MULTIXIDINA, DECORTEN—, así que basta
 *      con que una palabra larga y no genérica del nombre del retiro aparezca
 *      en el mío.
 *
 * EL LOTE NUNCA BASTA POR SÍ SOLO. Acota; no identifica.
 *
 * SESGO ELEGIDO: deja fuera casos legítimos cuando falta el registro Y el
 * catálogo llama al producto de otra forma. Es el error que se prefiere — un
 * aviso de más enseña a ignorar todos los avisos, y el criterio viejo acertaba
 * cero de tres.
 */
class DigemidMatch
{
    /**
     * Palabras que no distinguen un producto de otro: forma farmacéutica,
     * envase y presentación. Sin esta lista, «SOLUCION» casaría media farmacia.
     */
    public const GENERICAS = [
        'SOLUCION', 'SOLUCIÓN', 'TABLETA', 'TABLETAS', 'CAPSULA', 'CAPSULAS',
        'CÁPSULA', 'CÁPSULAS', 'COMPRIMIDO', 'COMPRIMIDOS', 'GRAGEA', 'GRAGEAS',
        'JARABE', 'CREMA', 'UNGUENTO', 'UNGÜENTO', 'POLVO', 'SUSPENSION',
        'SUSPENSIÓN', 'INYECTABLE', 'INYECT', 'AMPOLLA', 'AMPOLLAS', 'FRASCO',
        'CAJA', 'ORAL', 'TOPICA', 'TÓPICA', 'ESTERIL', 'ESTÉRIL', 'FORTE',
        'PLUS', 'RECUBIERTAS', 'RECUBIERTA', 'BLANDA', 'BLANDAS', 'GOTAS',
        'SPRAY', 'PARA', 'CON', 'SIN', 'DOSIS', 'UNIDAD', 'UNIDADES',
    ];

    /**
     * @param object      $alerta  Fila de digemid_alerts (product, title, affected_product_code).
     * @param string      $nombre  Nombre del producto en MI catálogo.
     * @param string|null $rs      Registro sanitario en MI catálogo, si lo hay.
     */
    public static function coincide(object $alerta, string $nombre, ?string $rs = null): bool
    {
        $rsAlerta = self::normalizarRs($alerta->affected_product_code ?? '');
        $rsMio    = self::normalizarRs($rs);

        if ($rsAlerta !== '' && $rsMio !== '') {
            return $rsAlerta === $rsMio;
        }

        return self::compartenMarca(
            (string) ($alerta->product ?: ($alerta->title ?? '')),
            $nombre
        );
    }

    /** «EN-05169» y «EN05169» son el mismo registro. */
    public static function normalizarRs($rs): string
    {
        return strtoupper(preg_replace('/[^A-Za-z0-9]/', '', (string) $rs));
    }

    /**
     * ¿Comparten una palabra que identifique la marca?
     *
     * Cuatro letras o más y no genérica: por debajo de eso entran «MG», «ML» y
     * los números de concentración, que casan con cualquier cosa.
     */
    public static function compartenMarca(string $delAlerta, string $mio): bool
    {
        $norm = fn ($s) => strtoupper(preg_replace('/[^A-Za-z0-9ÁÉÍÓÚÑáéíóúñ]+/u', ' ', $s));
        $a = $norm($delAlerta);
        $b = $norm($mio);

        foreach (preg_split('/\s+/', $a) as $t) {
            if (mb_strlen($t) < 4) continue;
            if (preg_match('/^\d+$/', $t)) continue;
            if (in_array($t, self::GENERICAS, true)) continue;
            if (str_contains($b, $t)) return true;
        }
        return false;
    }

    /** Los lotes de la columna `lot`, que trae varios separados por coma. */
    public static function lotes(?string $lot): array
    {
        return array_values(array_filter(
            array_map('trim', explode(',', (string) $lot)),
            fn ($l) => $l !== '' && strtoupper($l) !== 'SIN DATO'
        ));
    }
}
