<?php

namespace App\Support\Botica\Bot;

use App\Support\ProductoVigente;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Catálogo para el bot: busca productos del sistema aunque el cliente los
 * escriba mal («khamra», «mandaryn», «yumyum», «nitro wite», «hawas verde»).
 *
 * PRECIOS Y STOCK salen siempre de la tabla `products` de la empresa. Las
 * líneas y nombres de abajo (modelo de venta §4.1) SOLO sirven para reconocer
 * qué quiso decir el cliente y de qué línea es; no llevan cifras.
 */
final class Catalogo
{
    /** Palabras que no identifican un perfume (ya sin tildes). */
    private const VACIAS = [
        'hola', 'holi', 'buenas', 'buenos', 'buena', 'buen', 'dia', 'dias', 'tarde', 'tardes', 'noche', 'noches', 'oye', 'eh', 'este', 'esto', 'eso',
        'ese', 'esa', 'esos', 'esas', 'queria', 'quiero', 'quisiera', 'necesito', 'busco', 'saber', 'si', 'no', 'tienes', 'tienen', 'tiene',
        'tendras', 'hay', 'habra', 'queda', 'quedan', 'stock', 'disponible', 'disponibles', 'el', 'la', 'los', 'las', 'un', 'una', 'unos',
        'unas', 'de', 'del', 'al', 'a', 'en', 'por', 'para', 'me', 'te', 'mi', 'tu', 'su', 'que', 'q', 'y', 'e', 'o', 'u', 'con', 'sin', 'mas',
        'menos', 'ya', 'aun', 'todavia', 'ahora', 'ahorita', 'precio', 'precios', 'cuanto', 'cuesta', 'cuestan', 'sale', 'salen', 'vale',
        'valen', 'costo', 'como', 'cual', 'cuales', 'cuantos', 'cuantas', 'unidades', 'unidad', 'und', 'perfume', 'perfumes', 'frasco',
        'frascos', 'dame', 'deme', 'mandame', 'manda', 'pasame', 'pasa', 'separame', 'separa', 'separar', 'lista', 'catalogo', 'porfa',
        'porfavor', 'favor', 'plis', 'pls', 'mano', 'rey', 'king', 'tal', 'tambien', 'solo', 'nomas', 'otro', 'otra', 'oiga', 'disculpa',
        'gracias', 'es', 'son', 'era', 'tenias', 'vendes', 'venden', 'vende', 'cuentas', 'cuenta', 'tenga', 'tendra', 'sera', 'quieres',
        'quiere', 'mira', 'dime', 'dile', 'jaja', 'tienda', 'lo', 'le', 'se', 'ni', 'pero', 'porque', 'pues', 'ps', 'hacer', 'pedido', 'orden',
        'mil', 'con', 'ese', 'asi', 'bien', 'muy', 'harto', 'poco', 'algun', 'alguna', 'alguno', 'algo', 'todo', 'todos', 'toda', 'todas',
        'cada', 'otros', 'otras', 'nuevo', 'nueva', 'nuevos', 'nuevas', 'q', 'xq', 'xfa', 'pa', 'pal', 'ud', 'usted', 'ustedes', 'yo', 'tengo',
        'llevo', 'llevar', 'quiero', 'ver', 'sale', 'toy', 'estoy', 'esta', 'estan', 'esten', 'estas', 'pueden', 'puedes', 'puedo', 'podria',
        'podrias', 'mande', 'mando', 'manden', 'enviar', 'envia', 'enviame', 'envio', 'oferta', 'ofertas', 'grande', 'chico', 'ml',
    ];

    /** Marcas que el cliente nombra: no son parte del nombre del perfume. */
    private const MARCAS = [
        'armaf' => 'armaf', 'lattafa' => 'lattafa', 'rasasi' => 'hawas', 'afnan' => 'afnan', 'haramain' => 'haramain',
        'alharamain' => 'haramain', 'french' => 'french avenue', 'avenue' => 'french avenue',
    ];

    /** Palabras que delatan la línea de un nombre (modelo §4.1). Clave = línea. */
    private const LINEAS = [
        'hawas' => ['hawas'],
        'lattafa' => ['yara', 'khamrah', 'asad', 'hayaati', 'haya', 'jasoor', 'eclaire', 'lattafa', 'fakhar', 'badee'],
        'armaf' => ['odyssey', 'yum', 'club', 'armaf'],
        'afnan' => ['9pm', 'afnan'],
        'haramain' => ['amber', 'haramain'],
        'french avenue' => ['liquid', 'brun'],
        'otros' => ['arabian', 'nitro'],
    ];

    /** Nombres que piden los clientes (modelo §4.1). SOLO para reconocer. */
    private const CONOCIDOS = [
        'hawas' => ['Hawas Ice', 'Hawas Ice Freeze', 'Hawas Kobra', 'Hawas Diva', 'Hawas Malibú', 'Hawas Tropical', 'Hawas Black', 'Hawas Chrome'],
        'lattafa' => ['Yara', 'Yara Pink', 'Yara Elixir', 'Set Yara', 'Khamrah', 'Khamrah Qahwa', 'Asad', 'Asad Bourbon', 'Hayaati', 'Haya', 'Jasoor', 'Set Eclaire'],
        'armaf' => ['Odyssey Aqua', 'Odyssey Mega', 'Odyssey Limón', 'Odyssey Mandarin Sky', 'Yum Yum', 'Club de Nuit Elixir'],
        'afnan' => ['9PM Night', '9PM Rebel'],
        'haramain' => ['Amber Oud Gold'],
        'french avenue' => ['Liquid Brun'],
        'otros' => ['Arabian Sky', 'Nitro White'],
    ];

    /** Productos vigentes y con precio de la empresa. */
    public static function productos(int $cid): array
    {
        try {
            if (! Schema::hasTable('products')) return [];
            return DB::table('products')->where('company_id', $cid)
                ->whereRaw(ProductoVigente::sql('products'))
                ->where('price', '>', 0)
                ->orderBy('name')
                ->get(['id', 'name', 'price', 'stock', 'manufacturer', 'image_path'])
                ->all();
        } catch (\Throwable $e) {
            return [];
        }
    }

    /** Línea de un nombre de perfume («Hawas Ice» → hawas), o null. */
    public static function lineaDe(string $nombre, ?string $marca = null): ?string
    {
        $toks = array_map([Texto::class, 'fon'], Texto::palabras($nombre));
        foreach (self::LINEAS as $linea => $claves) {
            foreach ($claves as $k) {
                $kf = Texto::fon($k);
                foreach ($toks as $t) {
                    if ($t === $kf || (strlen($t) >= 5 && Texto::parecido($t, $kf) >= 0.85)) return $linea;
                }
            }
        }
        if ($marca) {
            $m = Texto::norm($marca);
            foreach (['rasasi' => 'hawas', 'lattafa' => 'lattafa', 'armaf' => 'armaf', 'afnan' => 'afnan', 'haramain' => 'haramain', 'french' => 'french avenue'] as $k => $l) {
                if (str_contains($m, $k)) return $l;
            }
        }
        return null;
    }

    /** Línea que nombra el cliente por la marca («el de lattafa» → lattafa). */
    public static function marcaEn(string $texto): ?string
    {
        foreach (Texto::palabras($texto) as $w) {
            $f = Texto::fon($w);
            foreach (self::MARCAS as $m => $linea) {
                if ($f === Texto::fon($m) || (strlen($f) >= 5 && Texto::parecido($f, Texto::fon($m)) >= 0.85)) return $linea;
            }
        }
        return null;
    }

    /**
     * Qué productos nombra el texto.
     *
     * @return array{items: array<int,array>, sobrantes: string[], marca: ?string}
     *   item: tipo (producto|agotado|conocido|varios), nombre, linea, row, opciones[], cantidad
     */
    public static function analizar(int $cid, string $texto): array
    {
        $todas = Texto::palabras($texto);
        $marca = self::marcaEn($texto);
        $vacias = array_flip(self::VACIAS);
        $marcasF = array_map([Texto::class, 'fon'], array_keys(self::MARCAS));

        // Palabras significativas, con su posición en el texto original.
        $sig = [];
        foreach ($todas as $i => $w) {
            if (isset($vacias[$w]) || ctype_digit($w) || preg_match('/^\d+x?$/', $w)) continue;
            $f = Texto::fon($w);
            if ($f === '' || in_array($f, $marcasF, true)) continue;
            $sig[] = ['w' => $w, 'f' => $f, 'i' => $i];
        }

        $candidatos = self::candidatos($cid);
        $items = [];
        $usadas = [];
        for ($vuelta = 0; $vuelta < 6; $vuelta++) {
            $mejor = self::mejor($sig, $usadas, $candidatos);
            if ($mejor === null) break;
            foreach (range($mejor['desde'], $mejor['hasta']) as $k) $usadas[$k] = true;
            $primero = $sig[$mejor['desde']]['i'];
            $cant = null;
            if ($primero > 0 && preg_match('/^(\d{1,4})x?$/', $todas[$primero - 1], $mm)) $cant = (int) $mm[1];
            $items[] = self::item($mejor, $cant);
        }

        // Dos ventanas pueden terminar en el mismo producto («yum yum», «yumyum»).
        $vistos = []; $unicos = [];
        foreach ($items as $it) {
            $clave = $it['tipo'] === 'varios' ? 'v:' . implode('|', array_map(fn ($c) => $c['nombre'], $it['_cands'])) : 'p:' . Texto::fon($it['nombre']);
            if (isset($vistos[$clave])) continue;
            $vistos[$clave] = true;
            unset($it['_cands']);
            $unicos[] = $it;
        }

        $sobrantes = [];
        foreach ($sig as $k => $s) if (! isset($usadas[$k])) $sobrantes[] = $s['w'];

        return ['items' => $unicos, 'sobrantes' => $sobrantes, 'marca' => $marca];
    }

    /** Un producto (o ninguno) para consultas de uno solo. */
    public static function buscar(int $cid, string $texto): ?array
    {
        $a = self::analizar($cid, $texto);
        return $a['items'][0] ?? null;
    }

    /** Hasta $limite productos con stock, los que más hay primero. */
    public static function enStock(int $cid, int $limite = 10, ?string $linea = null, array $excluir = []): array
    {
        $r = [];
        foreach (self::productos($cid) as $p) {
            if ((float) $p->stock <= 0 || in_array((int) $p->id, $excluir, true)) continue;
            if ($linea !== null && self::lineaDe($p->name, $p->manufacturer) !== $linea) continue;
            $r[] = $p;
        }
        // Por línea y nombre: con stock «sin límite» (≥ 1000) ordenar por cantidad no dice nada.
        usort($r, fn ($a, $b) => [(string) self::lineaDe($a->name, $a->manufacturer), $a->name] <=> [(string) self::lineaDe($b->name, $b->manufacturer), $b->name]);
        return array_slice($r, 0, $limite);
    }

    /** Una alternativa de la misma línea, con stock (modelo §4.4.2). */
    public static function alternativa(int $cid, ?string $linea, array $excluir = []): ?object
    {
        if (! $linea) return null;
        return self::enStock($cid, 1, $linea, $excluir)[0] ?? null;
    }

    /** Todas las cifras del catálogo, para el verificador: precios y stocks. */
    public static function cifras(int $cid): array
    {
        $c = [];
        foreach (self::productos($cid) as $p) {
            $c[] = (float) $p->price;
            $c[] = (float) $p->stock;
        }
        return $c;
    }

    // ═════════════════════════ coincidencia difusa ═════════════════════════

    private static function candidatos(int $cid): array
    {
        $c = [];
        $enCatalogo = [];
        foreach (self::productos($cid) as $p) {
            $toks = array_values(array_filter(array_map([Texto::class, 'fon'], Texto::palabras($p->name)), fn ($x) => $x !== ''));
            if (! $toks) continue;
            $c[] = [
                'origen' => 'catalogo', 'nombre' => $p->name, 'row' => $p, 'toks' => $toks, 'compacto' => implode('', $toks),
                'linea' => self::lineaDe($p->name, $p->manufacturer),
            ];
            $enCatalogo[] = implode('', $toks);
        }
        foreach (self::CONOCIDOS as $linea => $nombres) {
            foreach ($nombres as $n) {
                $toks = array_values(array_filter(array_map([Texto::class, 'fon'], Texto::palabras($n)), fn ($x) => $x !== ''));
                $compacto = implode('', $toks);
                $dup = false;
                foreach ($enCatalogo as $e) if (Texto::parecido($e, $compacto) >= 0.88) { $dup = true; break; }
                if ($dup) continue;
                $c[] = ['origen' => 'conocido', 'nombre' => $n, 'row' => null, 'toks' => $toks, 'compacto' => $compacto, 'linea' => $linea];
            }
        }
        return $c;
    }

    private static function igual(string $a, string $b): bool
    {
        if ($a === $b) return true;
        $m = min(strlen($a), strlen($b));
        return $m >= 5 && Texto::parecido($a, $b) >= 0.78;
    }

    /** La mejor ventana de palabras contra todos los candidatos, o null. */
    private static function mejor(array $sig, array $usadas, array $candidatos): ?array
    {
        $n = count($sig);
        $mejor = null;
        for ($s = 0; $s < $n; $s++) {
            if (isset($usadas[$s])) continue;
            for ($l = 1; $l <= 4 && $s + $l <= $n; $l++) {
                $hasta = $s + $l - 1;
                $corta = false;
                for ($k = $s; $k <= $hasta; $k++) if (isset($usadas[$k])) { $corta = true; break; }
                if ($corta) break;
                $ventana = array_slice($sig, $s, $l);
                $fw = array_column($ventana, 'f');
                $compacto = implode('', $fw);
                $acierto = [];
                foreach ($candidatos as $ci => $c) {
                    $exacto = Texto::parecido($compacto, $c['compacto']) >= 0.8;
                    $cubiertos = [];
                    $todas = true;
                    foreach ($fw as $w) {
                        $hit = false;
                        foreach ($c['toks'] as $ti => $t) {
                            if (self::igual($w, $t)) { $cubiertos[$ti] = true; $hit = true; }
                        }
                        if (! $hit) {   // «yumyum» contra «yum» + «yum»
                            for ($ti = 0; $ti + 1 < count($c['toks']); $ti++) {
                                if (strlen($w) >= 5 && Texto::parecido($w, $c['toks'][$ti] . $c['toks'][$ti + 1]) >= 0.85) {
                                    $cubiertos[$ti] = $cubiertos[$ti + 1] = true; $hit = true;
                                }
                            }
                        }
                        if (! $hit) { $todas = false; break; }
                    }
                    if (! $todas && ! $exacto) continue;
                    // Una sola palabra corta («ice», «pink») no basta salvo que sea el nombre entero.
                    if ($l === 1 && strlen($ventana[0]['w']) < 5 && ! $exacto) continue;
                    $puntos = $exacto ? 1.0 + Texto::parecido($compacto, $c['compacto']) : count($cubiertos) / max(1, count($c['toks']));
                    $acierto[] = ['c' => $c, 'puntos' => $puntos, 'exacto' => $exacto];
                }
                if (! $acierto) continue;
                usort($acierto, fn ($a, $b) => $b['puntos'] <=> $a['puntos']);
                $top = $acierto[0];
                $rango = [$top['exacto'] ? 1 : 0, $l, $top['puntos'], -$s];
                if ($mejor === null || $rango > $mejor['rango']) {
                    $mejor = ['rango' => $rango, 'desde' => $s, 'hasta' => $hasta, 'acierto' => $acierto];
                }
            }
        }
        return $mejor;
    }

    private static function item(array $mejor, ?int $cantidad): array
    {
        $a = $mejor['acierto'];
        $top = $a[0];
        // Empate (o casi) sin coincidencia exacta: el cliente dijo la línea, no el producto.
        $cercanos = $top['exacto'] ? [$top] : array_values(array_filter($a, fn ($x) => $x['puntos'] >= $top['puntos'] - 0.1));
        if (count($cercanos) > 1) {
            $cands = array_map(fn ($x) => $x['c'], $cercanos);
            $filas = array_values(array_filter(array_map(fn ($c) => $c['row'], $cands)));
            usort($filas, fn ($x, $y) => [(float) $y->stock > 0 ? 1 : 0, (float) $y->stock] <=> [(float) $x->stock > 0 ? 1 : 0, (float) $x->stock]);
            return [
                'tipo' => $filas ? 'varios' : 'conocido', 'nombre' => $cands[0]['nombre'], 'linea' => $cands[0]['linea'],
                'row' => null, 'opciones' => $filas, 'cantidad' => $cantidad, '_cands' => $cands,
            ];
        }
        $c = $top['c'];
        $tipo = $c['origen'] === 'conocido' ? 'conocido' : ((float) $c['row']->stock > 0 ? 'producto' : 'agotado');
        return [
            'tipo' => $tipo, 'nombre' => $c['nombre'], 'linea' => $c['linea'], 'row' => $c['row'],
            'opciones' => [], 'cantidad' => $cantidad, '_cands' => [$c],
        ];
    }
}
