<?php

namespace App\Console\Commands;

use App\Http\Controllers\Api\DigemidAlertController;
use Illuminate\Console\Command;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Schema;

/**
 * Trae al catálogo las alertas que el servicio propio ya descargó.
 *
 * POR QUÉ EXISTE. El portal de DIGEMID responde `error code: 1005` —veto por
 * ASN— a cualquier petición desde un proveedor de nube, así que el servidor no
 * puede leerlo. El servicio `digemid-alerts-api` rodea eso tomando las mismas
 * alertas de gob.pe, donde varias direcciones regionales las republican con el
 * PDF oficial idéntico byte a byte.
 *
 * Hasta ahora ese último tramo —pasar del servicio al catálogo— lo hacía el
 * NAVEGADOR, porque `/digemid-alerts/ingest` exige oauth + tenant + branch y
 * dárselos a un servicio sería darle acceso a toda la API. El precio era que
 * las alertas solo entraban cuando alguien abría la pantalla y pulsaba.
 *
 * Este comando cierra ese hueco por dentro: llama a `ingestarEntradas()`
 * directamente, sin HTTP y sin sesión, que es lo que permite programarlo. Las
 * alertas de DIGEMID son nacionales y el bloqueo de lotes no depende de qué
 * usuario esté mirando.
 *
 * La clave del servicio se queda en el servidor. La del navegador viaja en
 * /env.js y cualquiera la ve; ésta no sale de aquí.
 */
class ImportarAlertasDigemid extends Command
{
    protected $signature = 'digemid:importar
        {--limite=60 : Cuántas alertas pasar como máximo en esta corrida}
        {--dry-run : Dice qué haría, sin escribir nada}';

    protected $description = 'Pasa al catálogo las alertas que el servicio digemid-alerts-api ya descargó';

    public function handle(DigemidAlertController $controlador): int
    {
        $base = rtrim((string) config('services.digemid.url', env('DIGEMID_API_URL', '')), '/');
        $clave = (string) config('services.digemid.key', env('DIGEMID_API_KEY', ''));

        if ($base === '') {
            // Sin configurar no es un fallo: en las instancias que no tengan el
            // servicio, este comando sencillamente no aplica.
            $this->line('DIGEMID_API_URL sin configurar; no hay nada que importar.');

            return self::SUCCESS;
        }

        if (! Schema::hasTable('digemid_alerts')) {
            $this->warn('Esta instancia no tiene la tabla digemid_alerts.');

            return self::SUCCESS;
        }

        $limite = max(1, (int) $this->option('limite'));
        $ensayo = (bool) $this->option('dry-run');

        try {
            $delServicio = $this->alertasDelServicio($base, $clave);
        } catch (\Throwable $e) {
            $this->error('No se pudo consultar el servicio: ' . $e->getMessage());
            Log::warning('digemid:importar — servicio inalcanzable', ['error' => $e->getMessage()]);

            return self::FAILURE;
        }

        if (! $delServicio) {
            $this->line('El servicio no devolvió alertas.');

            return self::SUCCESS;
        }

        $faltan = $this->lasQueFaltan($delServicio);

        // De la más reciente a la más antigua. El id del servicio es el orden en
        // que las descargó, no la fecha de la alerta: ordenar por ahí dejaba las
        // más nuevas al final de la cola, que es justo lo que no se quiere.
        usort($faltan, fn ($a, $b) => [$b['anio'], (int) $b['numero_alerta']] <=> [$a['anio'], (int) $a['numero_alerta']]);

        $this->line(sprintf('El servicio tiene %d alertas; faltan %d en el catálogo.', count($delServicio), count($faltan)));

        if ($ensayo) {
            foreach (array_slice($faltan, 0, $limite) as $a) {
                $this->line(sprintf('  entraría  N.º %s-%s  %s', $a['numero_alerta'], $a['anio'], mb_substr((string) $a['titulo'], 0, 60)));
            }

            return self::SUCCESS;
        }

        $entradas = 0;
        $bloqueados = 0;
        $fallos = 0;

        foreach (array_slice($faltan, 0, $limite) as $alerta) {
            try {
                $pdf = Http::withHeaders($clave !== '' ? ['X-API-Key' => $clave] : [])
                    ->timeout(60)
                    ->get($base . '/alertas/' . $alerta['id'] . '/pdf');

                if (! $pdf->successful() || $pdf->body() === '') {
                    $fallos++;
                    $this->warn(sprintf('  N.º %s-%s: el PDF respondió %d',
                        $alerta['numero_alerta'], $alerta['anio'], $pdf->status()));
                    continue;
                }

                $r = $controlador->ingestarEntradas([[
                    'url_detalle'   => $alerta['url_pdf_original'] ?: ($base . '/alertas/' . $alerta['id']),
                    'listing_title' => $this->titulo($alerta),
                    'detail_html'   => $this->fichaSintetica($alerta),
                    'pdf_base64'    => base64_encode($pdf->body()),
                ]], true);

                $entradas += $r['imported'];
                $bloqueados += $r['blocked'];
                if ($r['errors']) {
                    $fallos++;
                    // Decir «fallos: 3» y callarse el motivo obliga a reproducirlo
                    // a mano para averiguar qué pasó. El motivo va aquí y al log.
                    // Truncado: el mensaje puede arrastrar el PDF entero —texto
                    // y base64— y llenar el log con cientos de miles de líneas.
                    $motivo = mb_substr(preg_replace('/\s+/', ' ', (string) $r['errors'][0]), 0, 180);
                    $this->warn(sprintf('  N.º %s-%s: %s',
                        $alerta['numero_alerta'], $alerta['anio'], $motivo));
                    Log::info('digemid:importar — entrada rechazada', [
                        'numero' => $alerta['numero_alerta'] . '-' . $alerta['anio'],
                        'motivo' => $motivo,
                    ]);
                } elseif ($r['imported'] === 0) {
                    // Ni error ni alta: la descartó la deduplicación. No es un
                    // fallo, pero sin decirlo parece que no hizo nada.
                    $this->line(sprintf('  N.º %s-%s: ya estaba, se omite',
                        $alerta['numero_alerta'], $alerta['anio']));
                }
            } catch (\Throwable $e) {
                $fallos++;
                $this->warn(sprintf('  N.º %s-%s: %s',
                    $alerta['numero_alerta'], $alerta['anio'],
                    mb_substr(preg_replace('/\s+/', ' ', $e->getMessage()), 0, 180)));
                Log::info('digemid:importar — alerta fallida', [
                    'numero' => $alerta['numero_alerta'] . '-' . $alerta['anio'],
                    'error'  => $e->getMessage(),
                ]);
            }
        }

        $this->info(sprintf('Importadas: %d · lotes bloqueados: %d · fallos: %d', $entradas, $bloqueados, $fallos));
        Log::info('digemid:importar', [
            'importadas' => $entradas,
            'bloqueados' => $bloqueados,
            'fallos'     => $fallos,
            'pendientes' => max(0, count($faltan) - $limite),
        ]);

        return self::SUCCESS;
    }

    /** Lee el flujo NDJSON del servicio: una alerta por línea. */
    private function alertasDelServicio(string $base, string $clave): array
    {
        $r = Http::withHeaders($clave !== '' ? ['X-API-Key' => $clave] : [])
            ->timeout(60)
            ->get($base . '/alertas/stream', ['limite' => 400]);

        if (! $r->successful()) {
            throw new \RuntimeException('HTTP ' . $r->status());
        }

        $filas = [];
        foreach (preg_split('/\r?\n/', $r->body()) as $linea) {
            $linea = trim($linea);
            if ($linea === '') continue;
            $d = json_decode($linea, true);
            if (! is_array($d) || isset($d['evento'])) continue;
            if (empty($d['numero_alerta']) || empty($d['anio'])) continue;
            // Sin PDF guardado, `/alertas/{id}/pdf` devuelve 404 y la entrada
            // se contaría como fallo en cada corrida, para siempre.
            if (empty($d['hash_pdf'])) continue;
            $filas[] = $d;
        }

        return $filas;
    }

    /** Las que el catálogo no tiene, comparando por número de alerta. */
    private function lasQueFaltan(array $delServicio): array
    {
        $codigos = DB::table('digemid_alerts')
            ->whereNotNull('code')
            ->pluck('code')
            ->map(fn ($c) => DigemidAlertController::numeroDeAlerta($c))
            ->filter()
            ->flip();

        return array_values(array_filter(
            $delServicio,
            fn ($a) => ! $codigos->has(((int) $a['numero_alerta']) . '-' . $a['anio'])
        ));
    }

    private function titulo(array $a): string
    {
        return 'ALERTA DIGEMID Nº ' . $a['numero_alerta'] . '-' . $a['anio']
            . ($a['titulo'] ? ' ' . $a['titulo'] : '');
    }

    /**
     * Ficha mínima con lo que `parseDetailHtml` busca: un <h1>, un enlace al
     * PDF y la fecha. Se arma explícita en vez de mandar la página de gob.pe,
     * que tiene otra estructura y despistaría al analizador.
     */
    private function fichaSintetica(array $a): string
    {
        $titulo = str_replace(['<', '>'], '', $this->titulo($a));
        $fecha = $a['fecha_emision'] ?? '';

        return '<html><head>'
            . ($fecha ? '<meta property="article:published_time" content="' . e($fecha) . '">' : '')
            . '</head><body><h1>' . e($titulo) . '</h1>'
            . '<a href="' . e((string) ($a['url_pdf_original'] ?? '')) . '">PDF</a>'
            . '</body></html>';
    }
}
