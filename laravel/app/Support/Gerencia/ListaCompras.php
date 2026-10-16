<?php

namespace App\Support\Gerencia;

use App\Support\ProductoVigente;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Schema;

/**
 * Lista de compras del bot de gerencia (WhatsApp) — «cuaderno de reposición».
 *
 * El titular dicta (texto o voz) «registra Miodel 10 unidades», «Miodel 1 caja
 * para comprar», «agrega paracetamol a la lista»… y el bot lo va ANOTANDO en la
 * tabla `purchase_wishlist`, acumulando renglones para el pedido. Luego pide
 * «lista de compras» y ve todo lo pendiente; «compré 2» / «compré todo» marca lo
 * hecho; «limpiar comprados» borra lo ya comprado.
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * POR QUÉ VIVE APARTE DE Bot.php
 * ─────────────────────────────────────────────────────────────────────────────
 * Todo el estado y la lógica quedan aquí para no chocar con otras ediciones de
 * Bot.php. El único enganche es UNA línea en Bot::responder() que llama a
 * {@see self::intentar()}. Esta clase maneja su PROPIO paso de flujo (una llave
 * de Cache independiente de la del bot), así que no toca el dispatcher de pasos.
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * REGLAS DEL PROYECTO
 * ─────────────────────────────────────────────────────────────────────────────
 * · NADA INVENTADO: si el nombre no cae en el catálogo, se guarda el texto libre
 *   tal cual (product_id NULL). Nunca se fabrica un producto ni un precio.
 * · MULTI-TENANT: se usa DB::table (se salta el TenantScope de Eloquent), así
 *   que company_id se filtra y se escribe SIEMPRE a mano.
 * · NUNCA LANZA: cualquier tropiezo se registra y se devuelve una disculpa; el
 *   webhook del bot no puede reventar por esto.
 */
class ListaCompras
{
    /** Memoria del paso propio (p. ej. «esperando el nombre del producto»). */
    private const TTL_FLUJO = 900;

    /** Unidades de compra que entendemos (regex, sin anclas). */
    private const UNIDADES = 'unidad(?:es)?|und|un\.|u\.|cajas?|caja|bl[ií]ster(?:es|s)?|blisters?|frascos?|frasco|tiras?|tableta?s?|pastillas?|paquetes?|paquete|sobres?|ampollas?|docenas?|cientos?|cient[oa]s?';

    /** Palabras de número dictadas (la voz a veces las escribe con letras). */
    private const NUMERO_PALABRA = [
        'un' => 1, 'uno' => 1, 'una' => 1, 'dos' => 2, 'tres' => 3, 'cuatro' => 4,
        'cinco' => 5, 'seis' => 6, 'siete' => 7, 'ocho' => 8, 'nueve' => 9,
        'diez' => 10, 'once' => 11, 'doce' => 12, 'docena' => 12,
    ];

    /**
     * Punto de entrada único desde el bot.
     *
     * Devuelve las respuestas (string[]) si el mensaje era de la lista de
     * compras, o NULL si no tiene nada que ver (el bot sigue su curso normal).
     *
     * @return string[]|null
     */
    public static function intentar(int $cid, string $numero, string $texto): ?array
    {
        try {
            return self::despacho($cid, $numero, $texto);
        } catch (\Throwable $e) {
            Log::warning('Gerencia lista-compras: ' . $e->getMessage());
            // Si estábamos en medio del flujo, devolvemos disculpa; si no,
            // dejamos que el bot siga (NULL) para no tragarnos un mensaje ajeno.
            return self::pendiente($cid, $numero) ? ['⚠️ No pude anotar eso ahora mismo. Intenta de nuevo.'] : null;
        }
    }

    /** @return string[]|null */
    private static function despacho(int $cid, string $numero, string $texto): ?array
    {
        $texto = trim($texto);
        $t     = mb_strtolower($texto);

        // ── Paso propio: estábamos esperando el nombre del producto ──────────
        if (self::pendiente($cid, $numero)) {
            if ($texto === '' || preg_match('/^(0|menu|menú|cancelar|nada|olvida|dejalo|déjalo)[.!]*$/u', $t)) {
                self::olvidarPaso($cid, $numero);
                return ['👍 Listo, no anoté nada.'];
            }
            self::olvidarPaso($cid, $numero);
            return [self::agregarDesdeTexto($cid, $numero, $texto)];
        }

        // ── Marcar comprado: «compré 2», «ya compré todo», «comprado 3» ──────
        if (preg_match('/\b(ya\s+)?(compr[eé]|comprad[oa]s?)\b/u', $t)) {
            return [self::marcar($cid, $t)];
        }

        // ── Limpiar: «limpiar comprados», «vaciar la lista», «borrar lista» ──
        if (preg_match('/\b(limpi[ao]r?|vac[íi]a[r]?|vaciar|borra[r]?|elimina[r]?)\b/u', $t)
            && preg_match('/\b(lista|compras?|comprad[oa]s?)\b/u', $t)) {
            $todo = (bool) preg_match('/\b(todo|toda|todos|todas|entera|completa)\b/u', $t);
            return [self::limpiar($cid, $todo)];
        }

        // ── ¿Es una orden de AGREGAR? (antes que la de listar, porque «agrega
        //    X a la lista de compras» contiene «lista de compras») ────────────
        if (self::esAgregar($t)) {
            $texto = self::quitarVerbos($texto);
            if (trim($texto) === '') {
                self::marcarPaso($cid, $numero);
                return ['🛒 ¿Qué producto anoto en la lista de compras? Dime el nombre y, si quieres, la cantidad («Miodel 10 unidades»).'];
            }
            return [self::agregarDesdeTexto($cid, $numero, $texto)];
        }

        // ── Ver la lista ─────────────────────────────────────────────────────
        if (preg_match('/\b(lista de compras|lista de la compra|lista de reposici[óo]n|ver (?:la )?lista|mostrar (?:la )?lista|qu[eé] (?:hay que|tengo que|falta|debo) comprar|qu[eé] comprar|por comprar|pendientes? de compra|qu[eé] falta comprar)\b/u', $t)) {
            return [self::listar($cid)];
        }

        // No es asunto de la lista de compras.
        return null;
    }

    // ═════════════════════════ operaciones ═════════════════════════

    /**
     * Anota un renglón. Resuelve el producto con la búsqueda difusa; si no lo
     * halla, guarda el nombre libre tal cual. Devuelve el acuse para WhatsApp.
     */
    public static function agregar(int $cid, string $producto, float $cantidad = 1, string $unidad = 'unidades', ?string $numero = null): string
    {
        if (! self::disponible()) {
            return '🛒 La lista de compras aún no está disponible en esta botica.';
        }

        $producto = trim(preg_replace('/\s+/u', ' ', $producto));
        if (mb_strlen($producto) < 2) {
            return '🛒 Dime el nombre del producto que quieres anotar.';
        }

        $hit    = self::resolver($cid, $producto);
        // Producto del catálogo → su nombre real; libre → capitalizado bonito.
        $nombre = $hit ? (string) $hit->name : mb_convert_case($producto, MB_CASE_TITLE, 'UTF-8');
        $unidad = self::normalizarUnidad($unidad, $cantidad);
        if ($cantidad <= 0) $cantidad = 1;

        DB::table('purchase_wishlist')->insert([
            'company_id'  => $cid,
            'product_id'  => $hit->id ?? null,
            'nombre_libre' => mb_substr($nombre, 0, 180),
            'cantidad'    => $cantidad,
            'unidad'      => $unidad,
            'estado'      => 'pendiente',
            'creado_por'  => $numero ? preg_replace('/\D/', '', $numero) : null,
            'created_at'  => now(),
            'updated_at'  => now(),
        ]);

        $pendientes = self::contarPendientes($cid);
        $cant       = self::formatoCantidad($cantidad);
        $marca      = $hit ? '' : ' _(no está en el catálogo, lo anoté tal cual)_';

        return "🛒 Anotado: *{$cant} {$unidad}* de *" . mb_substr($nombre, 0, 60) . "*.{$marca}\n"
            . "Van *{$pendientes}* por comprar. Escribe «lista de compras» para verla.";
    }

    /** Toma el texto ya sin verbos y extrae cantidad + unidad + producto. */
    private static function agregarDesdeTexto(int $cid, string $numero, string $texto): string
    {
        [$producto, $cantidad, $unidad] = self::parsear($texto);
        if (trim($producto) === '') {
            return '🛒 No entendí qué producto anotar. Prueba con «Miodel 10 unidades».';
        }
        return self::agregar($cid, $producto, $cantidad, $unidad, $numero);
    }

    /** La lista pendiente, bonita para WhatsApp. */
    public static function listar(int $cid): string
    {
        if (! self::disponible()) {
            return '🛒 La lista de compras aún no está disponible en esta botica.';
        }

        $filas = DB::table('purchase_wishlist')
            ->where('company_id', $cid)
            ->where('estado', 'pendiente')
            ->orderBy('id')
            ->get(['id', 'product_id', 'nombre_libre', 'cantidad', 'unidad']);

        if ($filas->isEmpty()) {
            return "🛒 *Lista de compras* — vacía.\n\nAnota con «registra Miodel 10 unidades» o «Miodel 1 caja para comprar».";
        }

        $out = "🛒 *Lista de compras* — " . $filas->count() . " por comprar\n";
        foreach ($filas as $i => $f) {
            $cant  = self::formatoCantidad((float) $f->cantidad);
            $marca = $f->product_id ? '' : ' ⚠️';
            $out  .= "\n*" . ($i + 1) . '.* ' . $cant . ' ' . $f->unidad
                . ' — ' . mb_substr((string) $f->nombre_libre, 0, 50) . $marca;
        }
        $out .= "\n\n_«compré 2» marca el ítem 2 · «compré todo» marca todo · «limpiar comprados» borra lo hecho._";
        $out .= "\n_⚠️ = no está en el catálogo._";

        return $out;
    }

    /** Marca comprado por número de renglón, o «todo». Devuelve la lista al día. */
    public static function marcar(int $cid, string $t): string
    {
        if (! self::disponible()) {
            return '🛒 La lista de compras aún no está disponible en esta botica.';
        }

        $todo = (bool) preg_match('/\b(todo|toda|todos|todas|entera|completa|la lista)\b/u', $t);

        $pendientes = DB::table('purchase_wishlist')
            ->where('company_id', $cid)->where('estado', 'pendiente')
            ->orderBy('id')->get(['id', 'nombre_libre', 'cantidad', 'unidad']);

        if ($pendientes->isEmpty()) {
            return '🛒 No hay nada pendiente por comprar.';
        }

        if ($todo) {
            DB::table('purchase_wishlist')
                ->where('company_id', $cid)->where('estado', 'pendiente')
                ->update(['estado' => 'comprado', 'comprado_at' => now(), 'updated_at' => now()]);
            return '✅ Marqué *todo* como comprado (' . $pendientes->count() . ' ítems).'
                . "\nEscribe «limpiar comprados» para vaciarlos de la lista.";
        }

        // «compré 2» → el 2.º renglón de la lista de pendientes.
        if (preg_match('/\b(\d+)\b/u', $t, $m)) {
            $idx = (int) $m[1] - 1;
            $obj = $pendientes[$idx] ?? null;
            if (! $obj) {
                return '🛒 No existe el ítem ' . $m[1] . ". Escribe «lista de compras» para ver los números.";
            }
            DB::table('purchase_wishlist')
                ->where('company_id', $cid)->where('id', $obj->id)
                ->update(['estado' => 'comprado', 'comprado_at' => now(), 'updated_at' => now()]);

            return '✅ Comprado: ' . self::formatoCantidad((float) $obj->cantidad) . ' ' . $obj->unidad
                . ' de *' . mb_substr((string) $obj->nombre_libre, 0, 50) . "*.\n\n" . self::listar($cid);
        }

        return "🛒 ¿Cuál compraste? Dime el número («compré 2») o «compré todo».";
    }

    /** Borra los renglones comprados (o TODA la lista si $todo). */
    public static function limpiar(int $cid, bool $todo = false): string
    {
        if (! self::disponible()) {
            return '🛒 La lista de compras aún no está disponible en esta botica.';
        }

        $q = DB::table('purchase_wishlist')->where('company_id', $cid);
        if (! $todo) $q->where('estado', 'comprado');

        $n = $q->delete();

        if ($todo) {
            return "🧹 Vacié la lista de compras completa ({$n} ítems).";
        }
        return $n > 0
            ? "🧹 Quité {$n} ítem(s) ya comprado(s) de la lista."
            : '🛒 No había comprados que limpiar.';
    }

    // ═════════════════════════ parseo ═════════════════════════

    /**
     * «Miodel 10 unidades» → ['Miodel', 10.0, 'unidades'].
     * «2 cajas de amoxicilina» → ['amoxicilina', 2.0, 'cajas'].
     * «paracetamol» → ['paracetamol', 1.0, 'unidades'].
     *
     * @return array{0:string,1:float,2:string}
     */
    public static function parsear(string $texto): array
    {
        $texto = self::quitarVerbos($texto);
        $work  = ' ' . mb_strtolower(trim($texto)) . ' ';

        $cantidad = 1.0;
        $unidad   = 'unidades';
        $u        = self::UNIDADES;

        // 1) número (dígitos) + unidad
        if (preg_match('/\s(\d+(?:[.,]\d+)?)\s*(' . $u . ')\s/u', $work, $m)) {
            $cantidad = (float) str_replace(',', '.', $m[1]);
            $unidad   = $m[2];
            $work     = str_replace($m[0], ' ', $work);
        }
        // 2) número en palabra + unidad («una caja», «dos cajas»)
        elseif (preg_match('/\s(' . implode('|', array_keys(self::NUMERO_PALABRA)) . ')\s+(' . $u . ')\s/u', $work, $m)) {
            $cantidad = (float) (self::NUMERO_PALABRA[$m[1]] ?? 1);
            $unidad   = $m[2];
            $work     = str_replace($m[0], ' ', $work);
        }
        // 3) solo unidad, sin número explícito → 1
        elseif (preg_match('/\s(' . $u . ')\s/u', $work, $m)) {
            $unidad = $m[1];
            $work   = preg_replace('/\s' . preg_quote($m[1], '/') . '\s/u', ' ', $work, 1);
        }
        // 4) solo un número suelto → cantidad, unidad por defecto
        elseif (preg_match('/\s(\d+(?:[.,]\d+)?)\s/u', $work, $m)) {
            $cantidad = (float) str_replace(',', '.', $m[1]);
            $work     = str_replace($m[0], ' ', $work);
        }

        // Lo que queda es el producto: limpio conectores y bordes.
        $prod = trim(preg_replace('/\s+/u', ' ', $work));
        $prod = preg_replace('/^(de|del|de la|el|la|los|las|un|una|unos|unas)\s+/u', '', $prod);
        $prod = trim(preg_replace('/[?¿!¡.,;:]+$/u', '', $prod));

        return [$prod, $cantidad, self::normalizarUnidad($unidad, $cantidad)];
    }

    /** Quita verbos de comando y las colas «para comprar», «a la lista», etc. */
    private static function quitarVerbos(string $texto): string
    {
        $t = $texto;
        // Verbos de anotar al inicio.
        $t = preg_replace('/^\s*(por favor\s+)?(reg[íi]stra(?:me)?|registra[r]?|an[óo]ta(?:me)?|anota[r]?|agr[eé]ga(?:me)?|agrega[r]?|ap[úu]nta(?:me)?|apunta[r]?|a[ñn][aá]de(?:me)?|a[ñn]adir|pon(?:me|er|é)?|añade)\s+/iu', ' ', $t);
        // Palabra suelta «comprar» / «compra» al inicio como verbo.
        $t = preg_replace('/^\s*compra[r]?\s+/iu', ' ', $t);
        // Colas de intención.
        $t = preg_replace('/\s+(para|por)\s+(la\s+)?(comprar|compra|reponer|reposici[óo]n)\s*$/iu', ' ', $t);
        $t = preg_replace('/\s+a\s+(la\s+)?(lista|compras)(\s+de\s+compras)?\s*$/iu', ' ', $t);
        $t = preg_replace('/\s+a\s+la\s+lista\s+de\s+compras\s*$/iu', ' ', $t);
        $t = preg_replace('/\s+de\s+compras?\s*$/iu', ' ', $t);
        return trim(preg_replace('/\s+/u', ' ', $t));
    }

    /** ¿El mensaje pide AGREGAR algo a la lista? */
    private static function esAgregar(string $t): bool
    {
        return (bool) (
            preg_match('/\b(reg[íi]stra|registra[r]?|an[óo]ta|anota[r]?|agr[eé]ga|agrega[r]?|ap[úu]nta|apunta[r]?|a[ñn][aá]de|a[ñn]adir)\b/u', $t)
            || preg_match('/\b(para|por)\s+(la\s+)?(comprar|compra|reponer|reposici[óo]n)\b/u', $t)
            || preg_match('/\ba\s+(la\s+)?(lista|compras)\b/u', $t)
            || preg_match('/^comprar?\s+\S/u', $t)
        );
    }

    // ═════════════════════════ resolución de producto ═════════════════════════

    /**
     * Búsqueda difusa contra el catálogo (espejo ligero de Bot::stock): ILIKE
     * directo y, si falla, distancia de edición sobre la primera palabra. Si no
     * halla nada, devuelve null y el llamador guarda el nombre libre.
     */
    private static function resolver(int $cid, string $nombre)
    {
        $termino = trim(mb_substr($nombre, 0, 60));
        if (mb_strlen($termino) < 2) return null;

        $hit = DB::table('products')->where('company_id', $cid)
            ->whereRaw(ProductoVigente::sql('products'))   // no se repone lo dado de baja
            ->where(function ($w) use ($termino) {
                $w->where('name', 'ILIKE', "%{$termino}%")
                  ->orWhere('generic_name', 'ILIKE', "%{$termino}%")
                  ->orWhere('barcode', $termino);
            })
            ->orderByDesc('stock')->limit(1)
            ->first(['id', 'name']);
        if ($hit) return $hit;

        // Fuzzy por edición sobre la primera palabra (voz fonética).
        $palabras = array_values(array_filter(preg_split('/\s+/u', mb_strtolower($termino)), fn ($w) => $w !== ''));
        if (! $palabras) return null;
        $larga = $palabras[0];
        foreach ($palabras as $p) if (mb_strlen($p) > mb_strlen($larga)) $larga = $p;
        $larga = self::sinTildes($larga);
        if (mb_strlen($larga) < 4) return null;

        $ini = substr($larga, 0, 1);
        $tol = max(2, (int) ceil(mb_strlen($larga) * 0.28));
        $cand = DB::table('products')->where('company_id', $cid)
            ->whereRaw(ProductoVigente::sql('products'))
            ->where('name', 'ILIKE', $ini . '%')->limit(5000)
            ->get(['id', 'name']);

        $best = null;
        $bd   = PHP_INT_MAX;
        foreach ($cand as $p) {
            $prim = self::sinTildes(preg_split('/\s+/u', trim(mb_strtolower((string) $p->name)))[0] ?? '');
            if ($prim === '') continue;
            if (abs(strlen($prim) - strlen($larga)) > $tol + 1) continue;
            $d = levenshtein(substr($larga, 0, 24), substr($prim, 0, 24));
            if ($d <= $tol && $d < $bd) { $bd = $d; $best = $p; }
        }
        return $best;
    }

    private static function sinTildes(string $t): string
    {
        return strtr($t, ['á' => 'a', 'é' => 'e', 'í' => 'i', 'ó' => 'o', 'ú' => 'u', 'ñ' => 'n', 'ü' => 'u']);
    }

    // ═════════════════════════ util ═════════════════════════

    private static function normalizarUnidad(string $u, float $cantidad = 1): string
    {
        $u = self::sinTildes(mb_strtolower(trim($u)));
        if ($u === '' || preg_match('/^(unidad|und|un\.?|u\.?)$/u', $u) || preg_match('/^unidad/u', $u)) return 'unidades';
        if (preg_match('/^caj/u', $u))  return 'cajas';
        if (preg_match('/^bl/u', $u))   return 'blísteres';
        if (preg_match('/^fr/u', $u))   return 'frascos';
        if (preg_match('/^ti/u', $u))   return 'tiras';
        if (preg_match('/^(tab|past)/u', $u)) return 'tabletas';
        if (preg_match('/^paq/u', $u))  return 'paquetes';
        if (preg_match('/^sob/u', $u))  return 'sobres';
        if (preg_match('/^amp/u', $u))  return 'ampollas';
        if (preg_match('/^doc/u', $u))  return 'docenas';
        return 'unidades';
    }

    private static function formatoCantidad(float $v): string
    {
        return rtrim(rtrim(number_format($v, 3, '.', ''), '0'), '.') ?: '0';
    }

    private static function contarPendientes(int $cid): int
    {
        return (int) DB::table('purchase_wishlist')
            ->where('company_id', $cid)->where('estado', 'pendiente')->count();
    }

    private static function disponible(): bool
    {
        try {
            return Schema::hasTable('purchase_wishlist');
        } catch (\Throwable $e) {
            return false;
        }
    }

    // ── paso propio (Cache) ──────────────────────────────────────────────────

    private static function llave(int $cid, string $numero): string
    {
        return "listacompras:{$cid}:" . preg_replace('/\D/', '', $numero);
    }

    private static function pendiente(int $cid, string $numero): bool
    {
        return Cache::get(self::llave($cid, $numero)) === 'esperando';
    }

    private static function marcarPaso(int $cid, string $numero): void
    {
        Cache::put(self::llave($cid, $numero), 'esperando', self::TTL_FLUJO);
    }

    private static function olvidarPaso(int $cid, string $numero): void
    {
        Cache::forget(self::llave($cid, $numero));
    }
}
