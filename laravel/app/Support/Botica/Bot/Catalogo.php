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
        // 20-10 (hallazgo 5): «avísame cuando haya» y «qué tal por allá» se tomaban por el perfume Haya (misma clave fonética).
        'haya', 'halla', 'alla', 'aya',
    ];

    /**
     * Jerga y muletillas que no son el nombre de un perfume (20-10, hallazgo 16): un sobrante hecho solo de esto
     * no merece «¿me mandas una foto de la caja?».
     */
    private const JERGA = [
        'pe', 'ps', 'bro', 'xfa', 'porfa', 'causa', 'amigo', 'amiga', 'pues', 'nomas', 'mano', 'oe', 'oye', 'ya', 'ok', 'oka', 'okey',
        'hola', 'holi', 'ola', 'buenas', 'wenas', 'hey', 'ey', 'plis', 'pls', 'xd', 'jaja', 'jeje', 'gracias', 'grax', 'thanks', 'king',
        'info', 'ahi', 'aca', 'aqui', 'listo', 'dale', 'anos', 'bot', 'eres', 'sos', 'hay', 'ay', 'ahorita', 'tengo', 'vamos', 'va',
        'oiga', 'senor', 'senorita', 'joven', 'jefe', 'jefa', 'brother', 'bro', 'pata', 'causita', 'reina', 'rey', 'amix', 'tia', 'tio',
        'quiero', 'dame', 'otro', 'otra', 'nuevo', 'bueno', 'buena', 'entonces', 'ahora', 'luego', 'despues', 'mejor', 'solo', 'solito',
        'saludos', 'bendiciones', 'perfumes', 'perfume', 'fragancia', 'fragancias', 'locion', 'colonia', 'aroma', 'olor', 'huele',
    ];

    /**
     * ¿Lo que sobró del análisis parece el nombre de un perfume? Sí cuando hay dos o más palabras que no son jerga, o una sola
     * de 5 letras o más que tampoco lo es. «quiero 3 bro», «cuántos años tienes» o «holaaa» no lo son.
     */
    public static function pareceNombre(array $sobrantes): bool
    {
        $jerga = array_flip(self::JERGA);
        $utiles = [];
        foreach ($sobrantes as $w) {
            $w = preg_replace('/(.)\1+/u', '$1', Texto::norm((string) $w));   // «holaaa» → «hola», «ricooo» → «rico»
            if ($w === '' || isset($jerga[$w]) || ctype_digit($w) || mb_strlen($w) < 3) continue;
            $utiles[] = $w;
        }
        if (count($utiles) >= 2) return true;
        return count($utiles) === 1 && mb_strlen($utiles[0]) >= 5;
    }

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
        // Alias que el dueño aprobó en Aprendizaje («cdn» → Club de Nuit…): sin alias en el texto, el texto no cambia.
        $texto = Aprendizaje::conAlias($cid, $texto);
        $todas = Texto::palabras($texto);
        $marca = self::marcaEn($texto);
        $vacias = array_flip(self::VACIAS);
        $marcasF = array_map([Texto::class, 'fon'], array_keys(self::MARCAS));
        $candidatos = self::candidatos($cid);
        // 20-10 (hallazgo 6): «french» es marca (French Avenue) pero también parte de «Odyssey French Kiss». Una palabra
        // de marca se conserva si figura en un nombre del catálogo y el cliente no nombró la marca completa.
        $toksCatalogo = [];
        foreach ($candidatos as $c) if ($c['origen'] === 'catalogo') foreach ($c['toks'] as $t) $toksCatalogo[$t] = true;
        $marcaCompleta = ['french' => 'avenue', 'avenue' => 'french'];
        $txtNorm = ' ' . implode(' ', $todas) . ' ';

        // Palabras significativas, con su posición en el texto original.
        $sig = [];
        foreach ($todas as $i => $w) {
            if (isset($vacias[$w]) || ctype_digit($w) || preg_match('/^\d+x?$/', $w)) continue;
            $f = Texto::fon($w);
            if ($f === '') continue;
            if (in_array($f, $marcasF, true)) {
                $otra = $marcaCompleta[$w] ?? null;
                $esMarca = ! isset($toksCatalogo[$f]) || ($otra !== null && str_contains($txtNorm, ' ' . $otra . ' '));
                if ($esMarca) continue;
            }
            $sig[] = ['w' => $w, 'f' => $f, 'i' => $i];
        }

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


    // ═════════════════════════ búsqueda semántica para el agente (20-10) ═════════════════════════

    /**
     * Alias con los que la gente pide los perfumes de ESTE catálogo (solo para reconocer; sin cifras).
     * Clave y valor ya normalizados (Texto::norm). Se aplican sobre el texto del cliente antes de comparar.
     */
    private const ALIAS = [
        'cdn' => 'club de nuit', 'club nuit' => 'club de nuit', 'club de nui' => 'club de nuit', 'de mujer' => 'woman', 'para mujer' => 'woman',
        'odisey' => 'odyssey', 'odissey' => 'odyssey', 'odysey' => 'odyssey', 'odyssei' => 'odyssey', 'odyssy' => 'odyssey', 'odissei' => 'odyssey',
        'mandaryn' => 'mandarin', 'mandarina' => 'mandarin', 'marshmelo' => 'marshmallow', 'marshmello' => 'marshmallow', 'gomango' => 'go mango',
        'tagher' => 'tag her', 'yumyum' => 'yum yum', 'bich party' => 'beach party', 'beach parti' => 'beach party', 'silage' => 'sillage',
        'malkea' => 'maleka', 'limon' => 'limoni', 'blck' => 'black', 'tofe cofe' => 'toffee coffee', 'toffe cofee' => 'toffee coffee',
        'toffe' => 'toffee', 'cofe' => 'coffee', 'frenchkiss' => 'french kiss', 'homme black' => 'homme black',
    ];

    /** Trigramas de caracteres de un texto ya normalizado («club de nuit» → « cl», «clu», «lub», …). */
    private static function trigramas(string $t): array
    {
        $t = ' ' . preg_replace('/\s+/', ' ', trim($t)) . ' ';
        $r = [];
        $n = mb_strlen($t);
        for ($i = 0; $i + 3 <= $n; $i++) $r[mb_substr($t, $i, 3)] = true;
        return $r;
    }

    /** Parecido entre una ventana del cliente y un nombre: contención (cuánto de lo escrito está en el nombre) y cobertura (cuánto del nombre nombró). */
    private static function puntuar(array $triW, array $triN): float
    {
        if (! $triW || ! $triN) return 0.0;
        $inter = count(array_intersect_key($triW, $triN));
        $cont = $inter / count($triW);
        $cober = $inter / count($triN);
        return round(0.6 * $cont + 0.4 * $cober, 3);
    }

    /**
     * Qué perfumes del catálogo se parecen a lo que escribió el cliente, con puntuación (0..1), para la herramienta
     * `buscar_perfume` del agente. NO depende solo de la clave fonética: combina (a) trigramas de caracteres sobre el
     * texto normalizado con alias del catálogo, (b) trigramas sobre la forma fonética y (c) lo que ya encontró
     * `analizar()`. Compara ventanas de 1 a 4 palabras (sin las vacías) contra cada nombre y contra el nombre sin
     * espacios («yumyum»). Devuelve los 3 mejores y si hay empate (el agente entonces pregunta cuál).
     *
     * La similitud por coseno con e5 no está disponible: el servicio Go (`bot-embed/go`) solo expone /clasificar.
     *
     * @return array{candidatos: array<int,array{id:?int,nombre:string,precio:?float,stock:?float,puntuacion:float,en_catalogo:bool,linea:?string}>, empate: bool, texto: string}
     */
    public static function sugerencias(int $cid, string $texto, int $limite = 3): array
    {
        $n = Texto::norm($texto);
        $n = preg_replace('/(.)\1{2,}/u', '$1', $n);                       // «holaaa» → «hola»
        foreach (self::ALIAS as $a => $b) $n = preg_replace('/\b' . preg_quote($a, '/') . '\b/u', $b, $n);
        $n = Aprendizaje::conAlias($cid, $n);                              // alias aprobados por el dueño (Aprendizaje)
        $vacias = array_flip(self::VACIAS);
        $jerga = array_flip(self::JERGA);
        $pal = array_values(array_filter(Texto::palabras($n), fn ($w) => ! isset($vacias[$w]) && ! isset($jerga[$w]) && ! ctype_digit($w) && mb_strlen($w) >= 3));
        $umbral = 0.6;
        $lineas = [];
        foreach (self::LINEAS as $claves) foreach ($claves as $k) $lineas[$k] = true;
        $puntos = [];                                                       // clave del candidato → mejor puntuación
        $cands = [];
        foreach (self::productos($cid) as $p) $cands['p:' . $p->id] = ['id' => (int) $p->id, 'nombre' => (string) $p->name, 'precio' => (float) $p->price, 'stock' => (float) $p->stock, 'en_catalogo' => true, 'linea' => self::lineaDe((string) $p->name, (string) ($p->manufacturer ?? ''))];
        foreach (self::CONOCIDOS as $linea => $nombres) foreach ($nombres as $nom) {
            $dup = false;
            foreach ($cands as $c) if ($c['en_catalogo'] && Texto::parecido(Texto::fon($c['nombre']), Texto::fon($nom)) >= 0.88) { $dup = true; break; }
            if (! $dup) $cands['c:' . Texto::norm($nom)] = ['id' => null, 'nombre' => $nom, 'precio' => null, 'stock' => null, 'en_catalogo' => false, 'linea' => $linea];
        }
        if ($pal) {
            $tri = [];
            foreach ($cands as $k => $c) {
                $nn = Texto::norm($c['nombre']);
                $fon = implode(' ', array_map([Texto::class, 'fon'], Texto::palabras($nn)));
                $tri[$k] = [self::trigramas($nn), self::trigramas(str_replace(' ', '', $nn)), self::trigramas($fon)];
            }
            $cnt = count($pal);
            for ($s = 0; $s < $cnt; $s++) {
                for ($l = 1; $l <= 4 && $s + $l <= $cnt; $l++) {
                    $w = implode(' ', array_slice($pal, $s, $l));
                    $tw = self::trigramas($w);
                    $twc = self::trigramas(str_replace(' ', '', $w));
                    $twf = self::trigramas(implode(' ', array_map([Texto::class, 'fon'], array_slice($pal, $s, $l))));
                    // Una sola palabra que es el nombre de la LÍNEA («odyssey», «club») no elige un perfume: tope 0,6 (empate → el agente pregunta).
                    $tope = $l === 1 && isset($lineas[$pal[$s]]) ? 0.6 : 1.0;
                    foreach ($tri as $k => [$tn, $tnc, $tnf]) {
                        $sc = min($tope, max(self::puntuar($tw, $tn), self::puntuar($twc, $tnc), self::puntuar($twf, $tnf)));
                        if ($sc > ($puntos[$k] ?? 0)) $puntos[$k] = $sc;
                    }
                }
            }
        }
        // Lo que ya reconoce el análisis fonético por ventanas vale como señal más (nunca como la única vía).
        foreach (self::analizar($cid, $texto)['items'] as $it) {
            if (in_array($it['tipo'], ['producto', 'agotado'], true) && ! empty($it['row'])) {
                $k = 'p:' . (int) $it['row']->id; $puntos[$k] = max($puntos[$k] ?? 0, 0.85);
            } elseif ($it['tipo'] === 'conocido') {
                $k = 'c:' . Texto::norm($it['nombre']); if (isset($cands[$k])) $puntos[$k] = max($puntos[$k] ?? 0, 0.8);
            } elseif ($it['tipo'] === 'varios') {
                foreach ($it['opciones'] as $o) { $k = 'p:' . (int) $o->id; $puntos[$k] = max($puntos[$k] ?? 0, 0.6); }
            }
        }
        // Un nombre conocido que NO está en el catálogo pesa un poco menos que uno con stock («odysey blck»: Homme Black antes que Hawas Black).
        foreach ($puntos as $k => $sc) if (! $cands[$k]['en_catalogo']) $puntos[$k] = round($sc * 0.9, 3);
        arsort($puntos);
        $salida = [];
        foreach ($puntos as $k => $sc) {
            if ($sc < $umbral) break;
            $salida[] = $cands[$k] + ['puntuacion' => $sc];
            if (count($salida) >= $limite) break;
        }
        $empate = count($salida) >= 2 && $salida[1]['puntuacion'] >= $salida[0]['puntuacion'] - 0.08;
        return ['candidatos' => $salida, 'empate' => $empate, 'texto' => $n];
    }

    // ═════════════════════════ coincidencia difusa ═════════════════════════

    private static function candidatos(int $cid): array
    {
        $c = [];
        $enCatalogo = [];
        foreach (self::productos($cid) as $p) {
            $crudas = array_values(array_filter(Texto::palabras($p->name), fn ($x) => Texto::fon($x) !== ''));
            $toks = array_map([Texto::class, 'fon'], $crudas);
            if (! $toks) continue;
            $c[] = [
                'origen' => 'catalogo', 'nombre' => $p->name, 'row' => $p, 'toks' => $toks, 'crudas' => $crudas, 'compacto' => implode('', $toks),
                'linea' => self::lineaDe($p->name, $p->manufacturer),
            ];
            $enCatalogo[] = implode('', $toks);
        }
        foreach (self::CONOCIDOS as $linea => $nombres) {
            foreach ($nombres as $n) {
                $crudas = array_values(array_filter(Texto::palabras($n), fn ($x) => Texto::fon($x) !== ''));
                $toks = array_map([Texto::class, 'fon'], $crudas);
                $compacto = implode('', $toks);
                $dup = false;
                foreach ($enCatalogo as $e) if (Texto::parecido($e, $compacto) >= 0.88) { $dup = true; break; }
                if ($dup) continue;
                $c[] = ['origen' => 'conocido', 'nombre' => $n, 'row' => null, 'toks' => $toks, 'crudas' => $crudas, 'compacto' => $compacto, 'linea' => $linea];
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
                            if (! self::igual($w, $t)) continue;
                            // 20-10 (hallazgo 14): una sola palabra que solo se PARECE a un pedazo del nombre («partir» ≈ «party»,
                            // «huaman» ≈ «woman») no basta: con una palabra se exige ≥ 0,85 de parecido fonético o literal.
                            if ($l === 1 && $w !== $t && max(Texto::parecido($w, $t), Texto::parecido($ventana[0]['w'], (string) ($c['crudas'][$ti] ?? ''))) < 0.85) continue;
                            $cubiertos[$ti] = true; $hit = true;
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
