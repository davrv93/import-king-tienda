<?php
namespace App\Support\Avisos;

use App\Support\PanicButton;
use App\Support\WhatsApp;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Botón de pánico — el aviso que no puede llegar tarde.
 *
 * Hoy PanicController manda el correo en el mismo momento del disparo. Esto es
 * el segundo canal: el correo se lee cuando se abre el correo, y en un asalto
 * eso puede ser mañana. WhatsApp suena.
 *
 * DESTINATARIOS. Único aviso que NO usa WhatsApp::destino: escribe a los
 * contactos de emergencia de PanicButton (panic.c{id}.contacts). El teléfono de
 * la empresa es el del mostrador — el mismo local del que se está avisando —, y
 * mandar ahí la alerta sería avisarle al asaltante.
 *
 * TEXTO. Se reutiliza PanicButton::message() tal cual, que es el mismo que ya
 * arma el correo y los enlaces wa.me. Si aquí se escribiera otro texto, el
 * dueño recibiría dos versiones del mismo hecho y tendría que decidir cuál cree.
 */
class PanicoAviso implements Aviso
{
    /**
     * Una alerta de pánico vale minutos, no horas. Pasada esta ventana el aviso
     * ya no sirve para reaccionar y solo asustaría de madrugada por algo
     * resuelto; el correo y el registro de alertas quedan como constancia.
     */
    private const VENTANA_MINUTOS = 45;

    public static function clave(): string { return 'panico'; }

    public static function titulo(): string { return 'Botón de pánico'; }

    public static function descripcion(): string
    {
        return 'Avisa por WhatsApp a tus contactos de emergencia en cuanto alguien dispara el botón de pánico desde la caja. Se suma al correo que ya se envía.';
    }

    public static function publico(): string { return 'dueno'; }

    public static function porDefecto(): bool { return true; }

    public static function frecuencia(): string { return 'evento'; }

    public static function mensajes(int $companyId, bool $ejemplo = false): array
    {
        try {
            $empresa = self::empresa($companyId);
            $tienda  = self::nombreTienda($empresa);
            $sede    = $empresa ? trim((string) ($empresa->direccion ?? '')) : '';
            $telefonos = self::telefonosEmergencia($companyId);

            if ($ejemplo) {
                return self::ejemplo($companyId, $tienda, $sede, $telefonos);
            }

            if (! $telefonos || ! Schema::hasTable('panic_alerts')) return [];

            // Solo alertas REALES: las de prueba se disparan desde la pantalla
            // de configuración y despertar a nadie por un simulacro es la forma
            // más rápida de que dejen de mirar estos mensajes.
            $filas = DB::table('panic_alerts')
                ->where('company_id', $companyId)          // DB::table no aplica el scope del tenant
                ->where('kind', 'real')
                ->where('created_at', '>=', now()->subMinutes(self::VENTANA_MINUTOS))
                ->orderBy('id')
                ->limit(10)
                ->get();

            $salida = [];
            foreach ($filas as $f) {
                $texto = PanicButton::message([
                    'is_test'  => false,
                    'store'    => $tienda,
                    'user'     => $f->user_name ?? 'Usuario',
                    'when'     => $f->created_at ? date('d/m/Y H:i', strtotime((string) $f->created_at)) : now()->format('d/m/Y H:i'),
                    'terminal' => $f->terminal ?? '',
                    'location' => $f->location ?: $sede,
                ]);

                foreach ($telefonos as $n) {
                    // La huella lleva el número: la restricción única de la cola
                    // es (empresa, dedupe), y sin él solo saldría el aviso al
                    // primer contacto de los tres.
                    $salida[] = [
                        'numero'       => $n,
                        'texto'        => $texto,
                        'dedupe'       => 'panico:' . $f->id . ':' . $n,
                        'dedupe_horas' => 24,
                    ];
                }
            }
            return $salida;
        } catch (\Throwable $e) {
            return [];
        }
    }

    /**
     * El ejemplo va SOLO al teléfono del dueño, no a los tres contactos de
     * emergencia: probar el canal no puede costar tres sustos. Por eso el texto
     * dice a cuántos llegaría de verdad — ese número es el dato que el dueño
     * necesita comprobar antes de confiar en el botón.
     */
    private static function ejemplo(int $companyId, string $tienda, string $sede, array $telefonos): array
    {
        $destino = WhatsApp::destino($companyId);
        if (! $destino) return [];

        $base = PanicButton::message([
            'is_test'  => true,
            'store'    => $tienda,
            'user'     => 'Prueba desde Configuración',
            'when'     => now()->format('d/m/Y H:i'),
            'location' => $sede,
        ]);

        $cuantos = count($telefonos);
        $base .= $cuantos > 0
            ? ' En una alerta real este mensaje sale a ' . $cuantos . ' contacto' . ($cuantos === 1 ? '' : 's') . ' de emergencia.'
            : ' OJO: no tienes contactos de emergencia con celular cargados, así que hoy una alerta real NO saldría por WhatsApp. Cárgalos en Configuración → Botón de pánico.';

        return [[
            'numero'       => $destino,
            'texto'        => $base,
            'dedupe'       => null,   // el botón «Probar» debe funcionar siempre
            'dedupe_horas' => 0,
        ]];
    }

    /** Celulares válidos de los contactos de emergencia, sin repetir. */
    private static function telefonosEmergencia(int $companyId): array
    {
        $out = [];
        foreach (PanicButton::contacts($companyId) as $c) {
            $n = WhatsApp::normalizar($c['phone'] ?? null);
            // Un contacto puede tener solo correo (PanicButton no exige celular):
            // se salta en silencio, ya recibió el correo.
            if ($n) $out[$n] = true;
        }
        return array_keys($out);
    }

    private static function empresa(int $companyId)
    {
        if (! Schema::hasTable('companies')) return null;
        return DB::table('companies')->where('id', $companyId)->first();
    }

    private static function nombreTienda($empresa): string
    {
        if (! $empresa) return 'tu negocio';
        $n = trim((string) ($empresa->nombre_comercial ?? $empresa->razon_social ?? ''));
        return $n !== '' ? $n : 'tu negocio';
    }
}
