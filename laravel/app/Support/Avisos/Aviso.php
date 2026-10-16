<?php
namespace App\Support\Avisos;

/**
 * Contrato de UN aviso por WhatsApp.
 *
 * Cada aviso es una clase suelta en este mismo espacio de nombres. Se añade
 * uno creando su archivo y registrándolo en Catalogo: no hay que tocar el
 * comando, ni la cola, ni la pantalla de configuración.
 *
 * Esa separación es deliberada. La alternativa —un comando gigante con un
 * `if` por aviso— convierte cada alta en un cambio de un archivo que todos
 * tocan, y ahí es donde aparecen los conflictos y las regresiones.
 *
 * DOS MODOS, y la diferencia importa:
 *
 *   mensajes($empresa, false) → lo que toca enviar AHORA. Puede devolver un
 *       arreglo vacío: lo normal es que un día no haya nada que avisar.
 *
 *   mensajes($empresa, true)  → un EJEMPLO con datos reales de la empresa,
 *       para el botón «Probar» de la pantalla de configuración. Es un ejemplo
 *       en el destinatario, no en el contenido: se manda al teléfono del
 *       dueño aunque el aviso sea para clientes, y las cifras son las de
 *       verdad. Un ejemplo con datos inventados no prueba nada — el fallo
 *       típico es justo que la consulta no devuelve lo que se creía.
 */
interface Aviso
{
    /** Identificador estable. Es la clave del interruptor: no se renombra. */
    public static function clave(): string;

    /** Nombre en la pantalla de configuración. */
    public static function titulo(): string;

    /** Una frase: qué avisa y cuándo. La lee el boticario, no un técnico. */
    public static function descripcion(): string;

    /**
     * A quién le llega:
     *   'dueno'   → al teléfono de la empresa. Sin consentimiento de por medio.
     *   'cliente' → a terceros. Exige que hayan aceptado y respeta la baja.
     */
    public static function publico(): string;

    /** Si viene encendido al activar WhatsApp en una empresa. */
    public static function porDefecto(): bool;

    /**
     * Cada cuánto se evalúa, para agrupar en la pantalla:
     *   'evento'  → lo dispara algo que pasa (una venta, un cierre de caja)
     *   'diario'  → una vez al día
     *   'continuo'→ cada vez que corre el comando
     */
    public static function frecuencia(): string;

    /**
     * Mensajes a enviar: [['numero' => '51…', 'texto' => '…'], …].
     *
     * NUNCA lanza: quien llama recorre avisos y empresas, y uno roto no puede
     * impedir que salgan los demás. Ante un problema, devuelve vacío.
     */
    public static function mensajes(int $companyId, bool $ejemplo = false): array;
}
