<?php

namespace App\Services;

final class SemanticDispatcher
{
    private const STOPWORDS = [
        'para','porque','por','que','con','sin','una','uno','unos','unas','los','las','del','de','el','la','en','al','se','me','mi','mis','tu','sus','es','son','hay','tiene','tienes','tengo','quiero','quisiera','necesito','puedo','puede','podria','podrias','tomar','comprar','dame','deme','porfa','favor','consulta','producto','productos','medicamento','medicamentos','pastilla','pastillas','jarabe','crema','tableta','tabletas','capsula','capsulas','ampolla','ampollas','gotas','mg','ml','mcg','g','gr','ui','iu','un','la','lo','le','les','nos','este','esta','esto','ese','esa','ahi','aqui','alli','mas','menos'
    ];

    private const INTENT_KEYWORDS = [
        'stock_producto' => ['stock','tienes','tienen','hay','queda','quedan','disponible','disponibles','inventario','existencia','existencias','lote','venden','habra','hay en tienda'],
        'precio_producto' => ['precio','cuesta','costo','coste','valor','barato','barata','oferta','promocion','promo','descuento','a cuanto','cuanto esta','cuanto sale','soles','s/'],
        'receta_producto' => ['receta','prescripcion','orden medica','sin receta','con receta','requiere receta','piden receta','controlado','receta especial','retenida'],
        'generico_producto' => ['generico','dci','equivalente','alternativa','marca','similar','mismo compuesto','principio activo'],
        'presentacion_producto' => ['presentacion','frasco','blister','tira','unidad','caja','jarabe','gotas','suspension','crema','gel','sobres','inyectable'],
        'dosis_producto' => ['dosis','cuanto tomar','cada cuanto','como tomar','posologia','cada horas','antes de comer','despues de comer'],
        'consulta_sintoma' => ['dolor','fiebre','tos','gripe','resfrio','diarrea','alergia','gastritis','hongos','ardor','orinar','cistitis','infeccion urinaria','que puedo tomar','me duele','malestar','picazon','ronchas','garganta','muela','mocos','nauseas'],
        'derivacion_sanitaria' => ['urgencia','derivar','doctor','medico','emergencia','alarma','sangre','dificultad respirar','dolor pecho','embarazada','bebe menor','convulsion'],
        'stock_temporada' => ['temporada','stock recomendado','reponer','comprar stock','demanda','campana','verano','invierno','dengue','friaje'],
        'pago_digital' => ['yape','plin','qr','pago movil','billetera digital','transferencia'],
        'pago_tarjeta' => ['tarjeta','pos','voucher','visa','mastercard','debito','credito','izipay','niubiz'],
        'delivery_consulta' => ['delivery','envio','domicilio','reparto','motorizado','courier','mandar','enviar'],
        'delivery_tiempo' => ['demora','tiempo','motorizado','ruta','cuanto tarda','seguimiento','tracking'],
        'delivery_pago' => ['contraentrega','pago delivery','pago al recibir','efectivo delivery'],
        'comprobante_boleta' => ['boleta','ticket','comprobante','dni'],
        'comprobante_factura' => ['factura','ruc','razon social'],
        'cambio_devolucion' => ['cambio','devolucion','garantia','anular','reembolso'],
        'derivar_qf' => ['qf','quimico farmaceutico','farmaceutico','doctor de farmacia'],
        'receta_digital' => ['receta digital','whatsapp','wsp','foto receta','pdf receta','imagen receta'],
        'cadena_frio' => ['cadena','frio','cadena frio','cadena de frio','refrigerado','refrigeracion','insulina','vacuna','conservadora','cooler'],
        'venta_unidad' => ['unidad','blister','tira','fraccionado','suelto','por pastilla','por unidad'],
        'precio_digemid' => ['digemid','observatorio','precio digemid','observatorio de precios'],
        'formato_limpieza' => ['limpieza','desinfeccion','aseo','anaqueles','checklist limpieza','formato limpieza'],
        'formato_temperatura' => ['temperatura','humedad','termohigrometro','registro ambiental','control ambiental'],
        'cierre_caja' => ['cerrar caja','cierre caja','cuadre','arqueo','cierre ciego','reporte cierre'],
        'compra_lote' => ['compra','compras','recepcion','mercaderia','proveedor','factura proveedor','crear lote'],
        'analitica_heatmap' => ['heatmap','mapa de calor','estacionalidad','producto por mes','que comprar','comprar stock'],
        'bloqueo_vencido' => ['vencido','vencimiento','bloquear lote','retirar lote','producto vencido'],
    ];

    private const COMMON_TERMS = [
        'dolor de cabeza','dolor garganta','dolor de garganta','dolor barriga','dolor de barriga','dolor muela','dolor de muela','me arde al orinar','infeccion urinaria','cadena de frio','sin receta','con receta','precio paracetamol','stock paracetamol','amoxicilina clavulanico','pastilla del dia siguiente','presion alta','azucar alta','nariz tapada','tos con flema','tos seca','pie de atleta','hongos vaginales','venta por unidad','pago con yape','pago con plin','boleta electronica','factura electronica','formato limpieza','temperatura humedad','cerrar caja','registrar compra','producto falsificado','heatmap ventas'
    ];

    private $data = [];
    private $preparedQueries = [];
    private $preparedProducts = [];
    private $dictionary = [];
    private $contextLabels = [];
    private $intentLabels = [];

    public function __construct(?string $datasetPath = null)
    {
        $defaultPath = function_exists('database_path')
            ? database_path('data/semanticDispatcherData.json')
            : dirname(__DIR__, 2) . '/database/data/semanticDispatcherData.json';

        $configuredPath = function_exists('config') ? config('semantic_dispatcher.dataset_path') : null;
        $path = $datasetPath ?: ($configuredPath ?: $defaultPath);

        if (! is_file($path)) {
            throw new \RuntimeException("Semantic dispatcher dataset not found: {$path}");
        }

        $decoded = json_decode((string) file_get_contents($path), true);
        if (! is_array($decoded)) {
            throw new \RuntimeException("Semantic dispatcher dataset is not valid JSON: {$path}");
        }

        $this->data = $decoded;
        $this->prepare();
    }

    public function dispatch(string $query, string $context = 'all', int $limit = 10): array
    {
        $results = $this->search($query, $context, $limit);
        $products = $this->searchProducts($query, 6);
        $diagnosis = $this->diagnose($query);
        $top = isset($results[0]) ? $results[0] : null;

        return [
            'query' => $query,
            'route' => $top['route'] ?? 'reports',
            'intent' => $top['intent'] ?? null,
            'confidence' => $top['score'] ?? 0,
            'result' => $top,
            'results' => $results,
            'products' => $products,
            'diagnosis' => $diagnosis,
            'stats' => $this->stats(),
        ];
    }

    public function search(string $query, string $context = 'all', int $limit = 10, float $minScore = 0.08): array
    {
        if (strlen($this->normalize($query)) < 2) {
            return [];
        }

        $limit = max(1, min(50, $limit));
        $analysis = $this->buildQueryAnalysis($query);
        $results = [];

        foreach ($this->preparedQueries as $doc) {
            $item = $doc['item'];
            if (! $this->contextMatches($item, $context)) {
                continue;
            }

            $base = $this->tokenScore($analysis['tokens'], $doc['tokens']);
            $phrase = $this->phraseScore($analysis['normalized'], $doc['normalized'], $analysis['compact'], $doc['compact']);
            $compactSeg = $this->compactSegmentScore($analysis['compactSegments'], $doc['compact']);
            $intent = $this->keywordIntentBoost($analysis, $item);
            $productBoost = $this->productAffinityBoost($analysis, $item);
            $explicitIntents = $this->analysisIntentIds($analysis);
            $intentPenalty = (count($explicitIntents) > 0 && ! in_array($item['intent'] ?? '', $explicitIntents, true)) ? -0.18 : 0;
            $productOnlyBoost = (count($explicitIntents) === 0 && $productBoost >= 0.1 && ($item['intent'] ?? '') === 'stock_producto') ? 0.26 : 0;
            $doseWithoutDosePenalty = (! in_array('dosis_producto', $explicitIntents, true) && ($item['intent'] ?? '') === 'dosis_producto') ? -0.14 : 0;
            $riskBoost = (! empty($item['requiresPrescription']) && ($this->textHasTerm($analysis['normalized'], $analysis['compact'], 'receta') || $this->textHasTerm($analysis['normalized'], $analysis['compact'], 'controlado'))) ? 0.12 : 0;
            $rankScore = ($base * 0.54) + $phrase + $compactSeg + $intent + $productBoost + $productOnlyBoost + $riskBoost + $intentPenalty + $doseWithoutDosePenalty;

            if ($rankScore >= $minScore) {
                $decorated = $this->decorateResult($item, $rankScore);
                $decorated['_rankScore'] = $rankScore;
                $results[] = $decorated;
            }
        }

        usort($results, function (array $a, array $b) {
            if ($a['_rankScore'] == $b['_rankScore']) {
                return strcmp($a['query'], $b['query']);
            }
            return ($a['_rankScore'] < $b['_rankScore']) ? 1 : -1;
        });

        $results = array_slice($results, 0, $limit);
        return array_map(function (array $result) {
            unset($result['_rankScore']);
            return $result;
        }, $results);
    }

    public function searchProducts(string $query, int $limit = 6, float $minScore = 0.12): array
    {
        if (strlen($this->normalize($query)) < 2) {
            return [];
        }

        $limit = max(1, min(50, $limit));
        $analysis = $this->buildQueryAnalysis($query);
        $results = [];

        foreach ($this->preparedProducts as $doc) {
            $product = $doc['product'];
            $base = $this->tokenScore($analysis['tokens'], $doc['tokens']);
            $phrase = $this->phraseScore($analysis['normalized'], $doc['normalized'], $analysis['compact'], $doc['compact']);
            $compactSeg = $this->compactSegmentScore($analysis['compactSegments'], $doc['compact']);
            $productBoost = $this->productAffinityBoost($analysis, $product);
            $score = min(1, max(0, ($base * 0.58) + $phrase + $compactSeg + $productBoost));

            if ($score >= $minScore) {
                $product['score'] = $score;
                $results[] = $product;
            }
        }

        usort($results, function (array $a, array $b) {
            if ($a['score'] == $b['score']) {
                return strcmp($a['name'], $b['name']);
            }
            return ($a['score'] < $b['score']) ? 1 : -1;
        });

        return array_slice($results, 0, $limit);
    }

    public function diagnose(string $query): array
    {
        $analysis = $this->buildQueryAnalysis($query);
        $raw = (string) $query;
        $rawNoAccents = $this->removeAccents($raw);
        preg_match_all('/[^A-Za-z0-9\s]/', $rawNoAccents, $specialMatches);
        $specialChars = $this->unique(isset($specialMatches[0]) ? $specialMatches[0] : []);

        $hasAccentMarks = $this->removeAccents($raw) !== $raw;
        $hasUppercase = preg_match('/[A-Z]/', $this->removeAccents($raw)) === 1;
        $hasLowercase = preg_match('/[a-z]/', $this->removeAccents($raw)) === 1;
        $noVisibleSpaces = strlen(trim($raw)) >= 8 && preg_match('/\s/', trim($raw)) !== 1;
        $attachedNumbers = preg_match('/[A-Za-z][0-9]|[0-9][A-Za-z]/', $this->removeAccents($raw)) === 1;

        $flags = [
            'caseInsensitive' => true,
            'accentInsensitive' => true,
            'specialCharsIgnored' => count($specialChars) > 0,
            'noSpacesDetected' => $noVisibleSpaces,
            'noSpacesSegmented' => $noVisibleSpaces && count($analysis['compactSegments']) > 0,
            'attachedUnitsDetected' => $attachedNumbers,
            'uppercaseDetected' => $hasUppercase,
            'lowercaseDetected' => $hasLowercase,
            'accentMarksDetected' => $hasAccentMarks,
            'specialChars' => $specialChars,
        ];

        $notes = [];
        if ($hasUppercase || $hasLowercase) {
            $notes[] = 'Mayusculas/minusculas neutralizadas';
        }
        if ($hasAccentMarks) {
            $notes[] = 'Acentos normalizados';
        }
        if (count($specialChars) > 0) {
            $notes[] = 'Caracteres especiales ignorados para el matching';
        }
        if ($attachedNumbers) {
            $notes[] = 'Numeros y unidades separados automaticamente';
        }
        if ($flags['noSpacesSegmented']) {
            $notes[] = 'Texto sin espacios segmentado con diccionario semantico';
        }
        if (count($analysis['synonymMatches']) > 0) {
            $notes[] = 'Sinonimos locales aplicados';
        }
        if (count($notes) === 0) {
            $notes[] = 'Entrada normalizada sin ajustes especiales';
        }

        $segments = [];
        foreach ($analysis['compactSegments'] as $segment) {
            $segments[] = ['term' => $segment['term'], 'source' => $segment['source']];
        }

        return [
            'query' => $raw,
            'normalized' => $analysis['normalized'],
            'compact' => $analysis['compact'],
            'tokens' => $analysis['tokens'],
            'flags' => $flags,
            'notes' => $notes,
            'synonymsMatched' => $analysis['synonymMatches'],
            'intentHits' => $analysis['intentHits'],
            'compactSegments' => $segments,
        ];
    }

    public function stats(): array
    {
        $queries = $this->data['queries'] ?? [];
        $products = $this->data['products'] ?? [];
        $synonyms = $this->data['synonyms'] ?? [];
        $byCategory = [];
        $requiresPrescription = 0;
        $saleFree = 0;
        $synonymVariants = 0;

        foreach ($queries as $item) {
            $category = $item['category'] ?? 'otros';
            $byCategory[$category] = ($byCategory[$category] ?? 0) + 1;
        }
        foreach ($products as $product) {
            $sale = (string) ($product['sale'] ?? '');
            if ($this->startsWith($sale, 'receta')) {
                $requiresPrescription++;
            }
            if ($this->startsWith($sale, 'venta_libre')) {
                $saleFree++;
            }
        }
        foreach ($synonyms as $variants) {
            $synonymVariants += is_array($variants) ? count($variants) : 0;
        }

        return [
            'version' => $this->data['version'] ?? null,
            'locale' => $this->data['locale'] ?? 'es-PE',
            'queries' => count($queries),
            'products' => count($products),
            'contexts' => count($this->data['contexts'] ?? []),
            'intents' => count($this->data['intents'] ?? []),
            'synonyms' => count($synonyms),
            'synonymVariants' => $synonymVariants,
            'requiresPrescription' => $requiresPrescription,
            'saleFree' => $saleFree,
            'byCategory' => $byCategory,
            'diagnostics' => ['case','accents','special_chars','attached_units','no_spaces','synonyms','fuzzy_typos'],
        ];
    }

    public function data(): array
    {
        return $this->data;
    }

    private function prepare(): void
    {
        $this->dictionary = $this->buildDictionary();

        $this->contextLabels = [];
        foreach ($this->data['contexts'] ?? [] as $context) {
            $this->contextLabels[$context['id']] = $context['label'];
        }

        $this->intentLabels = [];
        foreach ($this->data['intents'] ?? [] as $intent) {
            $this->intentLabels[$intent['id']] = $intent['label'];
        }

        foreach ($this->data['queries'] ?? [] as $item) {
            $text = $this->itemSearchText($item);
            $expanded = $this->expandWithSynonyms($text);
            $normalized = $this->normalize($text);
            $this->preparedQueries[] = [
                'item' => $item,
                'normalized' => $normalized,
                'compact' => $this->compactOfNormalized($normalized),
                'tokens' => $this->unique($this->tokenize($expanded)),
            ];
        }

        foreach ($this->data['products'] ?? [] as $product) {
            $text = $this->productSearchText($product);
            $expanded = $this->expandWithSynonyms($text);
            $normalized = $this->normalize($text);
            $this->preparedProducts[] = [
                'product' => $product,
                'normalized' => $normalized,
                'compact' => $this->compactOfNormalized($normalized),
                'tokens' => $this->unique($this->tokenize($expanded)),
            ];
        }
    }

    private function itemSearchText(array $item): string
    {
        return implode(' ', array_filter([
            $item['query'] ?? null,
            $item['answer'] ?? null,
            $item['category'] ?? null,
            $item['intent'] ?? null,
            $item['module'] ?? null,
            $item['product'] ?? null,
            $item['productId'] ?? null,
            $item['active'] ?? null,
            $item['saleCondition'] ?? null,
            implode(' ', $item['tags'] ?? []),
        ]));
    }

    private function productSearchText(array $product): string
    {
        return implode(' ', array_filter([
            $product['name'] ?? null,
            $product['id'] ?? null,
            $product['active'] ?? null,
            $product['category'] ?? null,
            $product['presentation'] ?? null,
            $product['sale'] ?? null,
            implode(' ', $product['aliases'] ?? []),
        ]));
    }

    private function buildQueryAnalysis(string $query): array
    {
        $raw = (string) $query;
        $normalized = $this->normalize($raw);
        $compact = $this->compactOfNormalized($normalized);
        $synonymMatches = $this->findSynonymMatches($raw);
        $expanded = $this->expandWithSynonyms($raw);
        $compactSegments = $this->segmentCompactQuery($raw);
        $segmentText = '';
        foreach ($compactSegments as $segment) {
            $segmentText .= ' ' . $segment['term'];
        }

        return [
            'raw' => $raw,
            'normalized' => $normalized,
            'compact' => $compact,
            'expanded' => $this->normalize($expanded . ' ' . $segmentText),
            'tokens' => $this->unique(array_merge($this->tokenize($expanded), $this->tokenize($segmentText))),
            'synonymMatches' => $synonymMatches,
            'intentHits' => $this->detectIntentHits($raw),
            'compactSegments' => $compactSegments,
        ];
    }

    private function buildDictionary(): array
    {
        $map = [];
        foreach (self::COMMON_TERMS as $term) {
            $this->addDictionaryTerm($map, $term, 'common');
        }
        foreach (self::INTENT_KEYWORDS as $intent => $words) {
            $this->addDictionaryTerm($map, str_replace('_', ' ', $intent), 'intent');
            foreach ($words as $word) {
                $this->addDictionaryTerm($map, $word, 'intent');
            }
        }
        foreach ($this->data['synonyms'] ?? [] as $canonical => $variants) {
            $this->addDictionaryTerm($map, (string) $canonical, 'synonym');
            foreach ((array) $variants as $variant) {
                $this->addDictionaryTerm($map, (string) $variant, 'synonym');
            }
        }
        foreach ($this->data['products'] ?? [] as $product) {
            $this->addDictionaryTerm($map, $product['name'] ?? '', 'product');
            $this->addDictionaryTerm($map, $product['active'] ?? '', 'product');
            $this->addDictionaryTerm($map, $product['id'] ?? '', 'product');
            foreach ($product['aliases'] ?? [] as $alias) {
                $this->addDictionaryTerm($map, (string) $alias, 'product');
            }
        }
        foreach ($this->data['queries'] ?? [] as $item) {
            $this->addDictionaryTerm($map, $item['product'] ?? '', 'queryProduct');
            $this->addDictionaryTerm($map, $item['active'] ?? '', 'queryProduct');
            foreach ($item['tags'] ?? [] as $tag) {
                $this->addDictionaryTerm($map, (string) $tag, 'queryTag');
            }
        }

        $rows = array_values($map);
        usort($rows, function (array $a, array $b) {
            $len = strlen($b['compact']) - strlen($a['compact']);
            if ($len !== 0) {
                return $len;
            }
            return strcmp($a['term'], $b['term']);
        });
        return $rows;
    }

    private function addDictionaryTerm(array &$map, string $value, string $source): void
    {
        $normalized = $this->normalize($value);
        $compact = $this->compactOfNormalized($normalized);
        if ($normalized === '' || strlen($compact) < 3) {
            return;
        }
        if (! isset($map[$compact])) {
            $map[$compact] = [
                'term' => $normalized,
                'compact' => $compact,
                'source' => $source,
                'tokens' => $this->tokenize($normalized),
            ];
        }
    }

    private function segmentCompactQuery(string $text): array
    {
        $compact = $this->compact($text);
        if (strlen($compact) < 7 || count($this->dictionary) === 0) {
            return [];
        }

        $hits = [];
        $occupied = array_fill(0, strlen($compact), false);
        foreach ($this->dictionary as $row) {
            if (strlen($row['compact']) < 4) {
                continue;
            }
            $idx = strpos($compact, $row['compact']);
            while ($idx !== false) {
                $end = $idx + strlen($row['compact']);
                $overlaps = false;
                for ($i = $idx; $i < $end; $i++) {
                    if (! empty($occupied[$i])) {
                        $overlaps = true;
                        break;
                    }
                }
                if (! $overlaps) {
                    for ($i = $idx; $i < $end; $i++) {
                        $occupied[$i] = true;
                    }
                    $row['start'] = $idx;
                    $row['end'] = $end;
                    $hits[] = $row;
                    break;
                }
                $idx = strpos($compact, $row['compact'], $idx + 1);
            }
        }

        usort($hits, function (array $a, array $b) {
            if ($a['start'] === $b['start']) {
                return strlen($b['compact']) - strlen($a['compact']);
            }
            return $a['start'] - $b['start'];
        });
        return array_slice($hits, 0, 12);
    }

    private function expandWithSynonyms(string $text): string
    {
        $extra = [];
        foreach ($this->findSynonymMatches($text) as $match) {
            $extra[] = $match['canonical'];
            foreach ($this->data['synonyms'][$match['canonical']] ?? [] as $variant) {
                $extra[] = (string) $variant;
            }
        }
        return trim($text . ' ' . implode(' ', $extra));
    }

    private function findSynonymMatches(string $text): array
    {
        $normalized = $this->normalize($text);
        $compact = $this->compact($text);
        $matches = [];
        foreach ($this->data['synonyms'] ?? [] as $canonical => $variants) {
            $forms = array_merge([(string) $canonical], (array) $variants);
            $hitForms = [];
            foreach ($forms as $form) {
                $nf = $this->normalize((string) $form);
                $cf = $this->compact((string) $form);
                if ($nf === '' || strlen($nf) < 2) {
                    continue;
                }
                if ($this->contains($normalized, $nf) || (strlen($cf) >= 4 && $this->contains($compact, $cf))) {
                    $hitForms[] = (string) $form;
                }
            }
            if (count($hitForms) > 0) {
                $matches[] = ['canonical' => (string) $canonical, 'variants' => $this->unique($hitForms)];
            }
        }
        return $matches;
    }

    private function detectIntentHits(string $query): array
    {
        $normalized = $this->normalize($query);
        $compact = $this->compact($query);
        $hits = [];
        foreach (self::INTENT_KEYWORDS as $intent => $words) {
            $matched = [];
            foreach ($words as $word) {
                if ($this->textHasTerm($normalized, $compact, $word)) {
                    $matched[] = $word;
                }
            }
            if (count($matched) > 0) {
                $hits[] = ['intent' => $intent, 'matched' => $this->unique($matched)];
            }
        }
        return $hits;
    }

    private function normalize(string $value): string
    {
        $value = $this->removeAccents($value);
        $value = function_exists('mb_strtolower') ? mb_strtolower($value, 'UTF-8') : strtolower($value);
        $value = preg_replace('/[\x{2018}\x{2019}\x{201A}\x{201B}]/u', "'", $value);
        $value = preg_replace('/[\x{201C}\x{201D}\x{201E}\x{201F}]/u', '"', $value);
        $value = preg_replace('/[\x{2013}\x{2014}\x{2212}]/u', '-', $value);
        $value = str_replace(['&','@','+'], [' y ','a',' mas '], $value);
        $value = preg_replace('/\b(s\s*\/\s*\.?|soles?)\b/u', ' soles ', $value);
        $value = preg_replace('/\bwhats\s*app\b/u', ' whatsapp ', $value);
        $value = preg_replace('/\bw\s*sp\b/u', ' wsp ', $value);
        $value = preg_replace('/\bx\s*q\b/u', ' porque ', $value);
        $value = preg_replace('/\bp\s*q\b/u', ' porque ', $value);
        $value = preg_replace('/\bq\b/u', ' que ', $value);
        $value = preg_replace('/\btmb\b/u', ' tambien ', $value);
        $value = preg_replace('/\bxfa\b/u', ' por favor ', $value);
        $value = preg_replace('/[^a-z0-9\s\/\.,;:_\(\)\[\]\{\}\#\*!\?\-]/u', ' ', $value);
        $value = preg_replace('/[\/\.,;:_\(\)\[\]\{\}\#\*!\?\-]+/u', ' ', $value);
        $value = preg_replace('/([a-z])([0-9])/u', '$1 $2', $value);
        $value = preg_replace('/([0-9])([a-z])/u', '$1 $2', $value);
        return trim(preg_replace('/\s+/u', ' ', $value) ?? '');
    }

    private function removeAccents(string $value): string
    {
        return strtr($value, [
            'á' => 'a', 'é' => 'e', 'í' => 'i', 'ó' => 'o', 'ú' => 'u', 'ü' => 'u', 'ñ' => 'n',
            'Á' => 'A', 'É' => 'E', 'Í' => 'I', 'Ó' => 'O', 'Ú' => 'U', 'Ü' => 'U', 'Ñ' => 'N',
            'à' => 'a', 'è' => 'e', 'ì' => 'i', 'ò' => 'o', 'ù' => 'u',
            'À' => 'A', 'È' => 'E', 'Ì' => 'I', 'Ò' => 'O', 'Ù' => 'U',
        ]);
    }

    private function compact(string $value): string
    {
        return $this->compactOfNormalized($this->normalize($value));
    }

    private function compactOfNormalized(string $value): string
    {
        return preg_replace('/[^a-z0-9]/u', '', $value) ?? '';
    }

    private function tokenize(string $value): array
    {
        $tokens = preg_split('/\s+/u', $this->normalize($value), -1, PREG_SPLIT_NO_EMPTY) ?: [];
        $out = [];
        foreach ($tokens as $token) {
            if (strlen($token) > 1 && ! in_array($token, self::STOPWORDS, true)) {
                $out[] = $token;
            }
        }
        return array_values($out);
    }

    private function unique(array $values): array
    {
        $out = [];
        foreach ($values as $value) {
            if ($value !== null && $value !== '' && ! in_array($value, $out, true)) {
                $out[] = $value;
            }
        }
        return array_values($out);
    }

    private function tokenScore(array $queryTokens, array $docTokens): float
    {
        if ($queryTokens === [] || $docTokens === []) {
            return 0.0;
        }
        $docSet = array_flip($docTokens);
        $weightedHits = 0.0;
        $possible = 0.0;
        foreach ($this->unique($queryTokens) as $token) {
            $weight = strlen($token) >= 8 ? 1.35 : (strlen($token) >= 5 ? 1.0 : 0.72);
            $possible += $weight;
            if ($this->hasFuzzyToken($token, $docSet, $docTokens)) {
                $weightedHits += $weight;
            }
        }
        return $possible > 0 ? $weightedHits / $possible : 0.0;
    }

    private function hasFuzzyToken(string $token, array $docSet, array $docTokens): bool
    {
        if (isset($docSet[$token])) {
            return true;
        }
        if (strlen($token) < 4) {
            return false;
        }
        foreach ($docTokens as $candidate) {
            if (strlen($candidate) < 4) {
                continue;
            }
            if ($this->startsWith($candidate, $token) || $this->startsWith($token, $candidate)) {
                return true;
            }
            $maxDistance = strlen($token) >= 8 && strlen($candidate) >= 8 ? 2 : 1;
            if (levenshtein($token, $candidate) <= $maxDistance) {
                return true;
            }
        }
        return false;
    }

    private function phraseScore(string $normalizedQuery, string $normalizedDoc, string $compactQuery = '', string $compactDoc = ''): float
    {
        if ($normalizedQuery === '' || $normalizedDoc === '') {
            return 0.0;
        }
        if ($this->contains($normalizedDoc, $normalizedQuery)) {
            return 0.35;
        }
        if (strlen($compactQuery) >= 6 && $this->contains($compactDoc, $compactQuery)) {
            return 0.32;
        }
        $parts = array_values(array_filter(explode(' ', $normalizedQuery), function (string $part) {
            return strlen($part) > 3;
        }));
        for ($i = 0; $i < count($parts) - 1; $i++) {
            if ($this->contains($normalizedDoc, $parts[$i] . ' ' . $parts[$i + 1])) {
                return 0.18;
            }
        }
        return 0.0;
    }

    private function compactSegmentScore(array $segments, string $compactDoc): float
    {
        if (count($segments) === 0 || $compactDoc === '') {
            return 0.0;
        }
        $hits = 0.0;
        $possible = 0.0;
        foreach ($segments as $segment) {
            $weight = strlen($segment['compact']) >= 8 ? 1.25 : 1.0;
            $possible += $weight;
            if ($this->contains($compactDoc, $segment['compact'])) {
                $hits += $weight;
            }
        }
        return $possible > 0 ? min(0.28, ($hits / $possible) * 0.28) : 0.0;
    }

    private function keywordIntentBoost(array $analysis, array $item): float
    {
        $boost = 0.0;
        foreach ($analysis['intentHits'] as $hit) {
            $intent = $hit['intent'];
            if (($item['intent'] ?? null) === $intent) {
                $boost += 0.36;
            }
            if ($intent === 'precio_producto' && ($item['module'] ?? null) === 'pos') {
                $boost += 0.08;
            }
            if ($intent === 'stock_producto' && ($item['module'] ?? null) === 'inventory') {
                $boost += 0.08;
            }
            if ($intent === 'receta_producto' && (($item['category'] ?? null) === 'regulatorio' || ! empty($item['requiresPrescription']))) {
                $boost += 0.10;
            }
            if ($intent === 'consulta_sintoma' && ($item['category'] ?? null) === 'sintoma') {
                $boost += 0.10;
            }
        }
        return $boost;
    }

    private function analysisIntentIds(array $analysis): array
    {
        $ids = [];
        foreach ($analysis['intentHits'] as $hit) {
            if (! empty($hit['intent']) && ! in_array($hit['intent'], $ids, true)) {
                $ids[] = $hit['intent'];
            }
        }
        return $ids;
    }

    private function productAffinityBoost(array $analysis, array $itemOrProduct): float
    {
        $terms = [];
        foreach (['product','name','active','productId','id'] as $key) {
            if (! empty($itemOrProduct[$key])) {
                $terms[] = $itemOrProduct[$key];
            }
        }
        foreach ($itemOrProduct['tags'] ?? [] as $tag) {
            $terms[] = $tag;
        }
        foreach ($itemOrProduct['aliases'] ?? [] as $alias) {
            $terms[] = $alias;
        }

        $best = 0.0;
        foreach ($terms as $term) {
            $normalized = $this->normalize((string) $term);
            $compact = $this->compactOfNormalized($normalized);
            if ($normalized === '' || strlen($compact) < 3) {
                continue;
            }
            if ($this->contains($analysis['normalized'], $normalized)) {
                $best = max($best, 0.22);
            }
            if (strlen($compact) >= 4 && $this->contains($analysis['compact'], $compact)) {
                $best = max($best, strlen($compact) >= 8 ? 0.25 : 0.14);
            }
            $termTokens = $this->tokenize($normalized);
            $common = 0;
            foreach ($termTokens as $token) {
                if (in_array($token, $analysis['tokens'], true)) {
                    $common++;
                }
            }
            if ($common > 0 && count($termTokens) > 0) {
                $best = max($best, min(0.18, ($common / count($termTokens)) * 0.18));
            }
        }
        return $best;
    }

    private function textHasTerm(string $normalizedQuery, string $compactQuery, string $term): bool
    {
        $normalized = $this->normalize($term);
        $compact = $this->compact($term);
        if ($normalized === '' || strlen($normalized) < 2) {
            return false;
        }
        return $this->contains($normalizedQuery, $normalized) || (strlen($compact) >= 4 && $this->contains($compactQuery, $compact));
    }

    private function contextMatches(array $item, string $context): bool
    {
        if ($context === '' || $context === 'all') {
            return true;
        }
        return ($item['category'] ?? null) === $context
            || ($item['intent'] ?? null) === $context
            || ($item['module'] ?? null) === $context
            || ($item['saleCondition'] ?? null) === $context;
    }

    private function decorateResult(array $item, float $score): array
    {
        $item['score'] = min(1, max(0, $score));
        $item['categoryLabel'] = $this->contextLabels[$item['category'] ?? ''] ?? ($item['category'] ?? '');
        $item['intentLabel'] = $this->intentLabels[$item['intent'] ?? ''] ?? ($item['intent'] ?? '');
        $item['route'] = $item['module'] ?? 'reports';
        return $item;
    }

    private function contains(string $haystack, string $needle): bool
    {
        if ($needle === '') {
            return false;
        }
        return strpos($haystack, $needle) !== false;
    }

    private function startsWith(string $haystack, string $needle): bool
    {
        return $needle === '' || strpos($haystack, $needle) === 0;
    }
}
