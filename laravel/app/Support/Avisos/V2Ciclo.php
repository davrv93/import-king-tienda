<?php

namespace App\Support\Avisos;

use App\Support\GlobalSetting;
use App\Support\WhatsApp;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\Log;

/**
 * Lo que pasa FUERA de Laravel cuando la app «Avisos por WhatsApp v2» cambia
 * de estado en el Hub (instalar, activar, pausar, desinstalar).
 *
 * Casi toda la v2 se apaga sola: cada método de {@see V2} devuelve el valor
 * neutro en cuanto {@see V2::activa()} dice que no, y lo mismo hace el pod
 * (interno/whatsapp/v2.go). Lo único que NO pregunta por la licencia son los
 * FLUJOS: los ejecuta evolution-go por su cuenta al recibir cada mensaje, y
 * con la v2 desinstalada seguirían contestando a los clientes —y marcando el
 * webhook para que el bot de la v1 se calle—. Por eso se pausan aquí.
 *
 * Simetría: se anotan los que se pausaron por esta vía y se reactivan al
 * volver a activar la app. Un flujo que el dueño ya tenía en pausa no se toca.
 *
 * Nunca lanza: el Hub tiene que poder pausar/desinstalar aunque el servidor
 * de WhatsApp esté caído. Lo que no se pudo hacer queda en el log.
 */
class V2Ciclo
{
    /** Transporte sustituible en pruebas: fn(string $metodo, string $ruta, ?array $cuerpo, string $instancia): array{0:int,1:mixed,2:?string} */
    public static $transporte = null;

    private static function clavePausados(int $companyId): string
    {
        return "whatsapp.c{$companyId}.v2.flujos_pausados";
    }

    private static function pedir(string $metodo, string $ruta, ?array $cuerpo, string $instancia): array
    {
        $t = self::$transporte;
        return is_callable($t) ? $t($metodo, $ruta, $cuerpo, $instancia) : WhatsApp::pedirFlujosGo($metodo, $ruta, $cuerpo, $instancia);
    }

    /**
     * @param string $estado 'active' | 'paused' | 'uninstalled'
     * @return array{pausados:string[], reactivados:string[]}
     */
    public static function alCambiarEstado(int $companyId, string $estado): array
    {
        $r = ['pausados' => [], 'reactivados' => []];
        if ($companyId <= 0) return $r;

        // La licencia se cachea 30 s (V2::activa): sin esto el webhook seguiría
        // aplicando las reglas v2 medio minuto después de desinstalar.
        Cache::forget("avisos-v2:{$companyId}");

        try {
            return $estado === 'active' ? self::reactivar($companyId) : self::pausar($companyId);
        } catch (\Throwable $e) {
            Log::warning("Avisos v2: no se pudieron ajustar los flujos de la empresa {$companyId} al pasar a «{$estado}»: " . $e->getMessage());
            return $r;
        }
    }

    /** Instancia Go de la empresa, o null si su servidor no es evolution-go (sin flujos). */
    private static function instanciaGo(int $companyId): ?string
    {
        $instancia = trim((string) WhatsApp::config($companyId)['instance']);
        if ($instancia === '' || (self::$transporte === null && ! WhatsApp::configuradoGo())) return null;
        return Procesador::motorReparto($instancia) === 'go' ? $instancia : null;
    }

    private static function pausar(int $companyId): array
    {
        $r = ['pausados' => [], 'reactivados' => []];
        $instancia = self::instanciaGo($companyId);
        if ($instancia === null) return $r;

        [$status, $datos, $err] = self::pedir('GET', '', null, $instancia);
        if ($err !== null || $status !== 200 || ! is_array($datos['data'] ?? null)) {
            Log::warning("Avisos v2: no se pudo listar los flujos de {$instancia} para pausarlos (HTTP {$status}).");
            return $r;
        }

        foreach ($datos['data'] as $f) {
            if (! is_array($f) || ($f['estado'] ?? '') !== 'activo' || empty($f['id'])) continue;
            $id = (string) $f['id'];
            [$st] = self::pedir('POST', '/' . rawurlencode($id) . '/pausar', null, $instancia);
            if ($st >= 200 && $st < 300) {
                $r['pausados'][] = $id;
            } else {
                Log::warning("Avisos v2: el flujo {$id} de {$instancia} no se pudo pausar (HTTP {$st}).");
            }
        }

        if ($r['pausados']) {
            // Se suman a los que ya estuvieran anotados (pausar dos veces seguidas
            // no puede olvidar los de la primera).
            $previos = json_decode((string) GlobalSetting::get(self::clavePausados($companyId), '[]'), true);
            $todos = array_values(array_unique(array_merge(is_array($previos) ? $previos : [], $r['pausados'])));
            GlobalSetting::set(self::clavePausados($companyId), json_encode($todos));
            Log::info("Avisos v2: empresa {$companyId} — " . count($r['pausados']) . ' flujo(s) pausado(s) al pausar/desinstalar la app.');
        }
        return $r;
    }

    private static function reactivar(int $companyId): array
    {
        $r = ['pausados' => [], 'reactivados' => []];
        $ids = json_decode((string) GlobalSetting::get(self::clavePausados($companyId), '[]'), true);
        if (! is_array($ids) || ! $ids) return $r;

        $instancia = self::instanciaGo($companyId);
        if ($instancia === null) return $r;   // se conservan para cuando vuelva a Go

        $quedan = [];
        foreach ($ids as $id) {
            [$st] = self::pedir('POST', '/' . rawurlencode((string) $id) . '/activar', null, $instancia);
            if ($st >= 200 && $st < 300) {
                $r['reactivados'][] = (string) $id;
            } elseif ($st === 404) {
                // Borrado mientras la app estaba pausada: no hay nada que devolver.
            } else {
                $quedan[] = (string) $id;
                Log::warning("Avisos v2: el flujo {$id} de {$instancia} no se pudo reactivar (HTTP {$st}).");
            }
        }
        GlobalSetting::set(self::clavePausados($companyId), json_encode($quedan));
        return $r;
    }
}
