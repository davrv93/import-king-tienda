<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Protege el rastro del arqueo: nadie borra en silencio un movimiento de una
 * caja ya cerrada.
 *
 * ── POR QUÉ EXISTE ──────────────────────────────────────────────────────────
 *
 * El 12-09-2026, comparando el esperado que calcula el motor Go contra el que
 * Laravel dejó escrito en `cash_reconciliations`, salieron DOS sesiones que no
 * cuadraban de 84. Ninguna era un fallo de cálculo:
 *
 *   · boticalima2 #3 — Laravel guardó efectivo 151,00 + yape 100,00; hoy sale
 *     efectivo 251,00 + yape 0. El TOTAL es idéntico (251,00): sólo cambió el
 *     reparto, que es lo que deja un traspaso de efectivo a yape cuyos
 *     movimientos ya no existen. Los ids de `cash_movements` son 1,2,15,16,17:
 *     faltan del 3 al 14.
 *
 *   · emanuelpharma #1 — hoy tiene 0 ventas y 0 movimientos, así que su
 *     esperado sólo puede ser el fondo (10,00). Laravel guardó 130,00. La
 *     tabla está vacía pero su secuencia llegó a 8.
 *
 * Y NO fue la aplicación: no hay ruta DELETE de movimientos, ni una sola
 * sentencia de borrado en el PHP ni en el pod Go. Tampoco fue el
 * `ON DELETE CASCADE` desde `cash_sessions`: en las dos bases las sesiones
 * están completas (max(id) = count = secuencia, sin huecos). Fue SQL a mano.
 *
 * El daño no es perder unas filas: es que el ticket de cierre sellado afirma un
 * arqueo que los datos ya no sostienen. Un turno cuadrado deja de poder
 * reconstruirse, y eso se descubre justo cuando hace falta.
 *
 * ── LO QUE HACE ─────────────────────────────────────────────────────────────
 *
 *  1. `cash_deletion_log`: tabla de sólo-añadir con la fila completa que se
 *     intentó borrar, quién y desde qué aplicación.
 *  2. Un disparador BEFORE DELETE sobre `cash_movements` que RECHAZA el borrado
 *     si su caja está CERRADA, y lo permite (dejando constancia) si sigue
 *     abierta — un movimiento mal tecleado en el turno en curso se puede
 *     corregir; uno de un turno ya arqueado, no.
 *  3. Lo mismo sobre `cash_sessions`: borrar una sesión se rechaza siempre. La
 *     aplicación no lo hace nunca, y el CASCADE la convertiría en una forma
 *     silenciosa de llevarse los movimientos por delante.
 *
 * ⚠ LÍMITE CONOCIDO, y conviene saberlo: cuando el disparador RECHAZA, el
 * INSERT en `cash_deletion_log` se deshace con la transacción —Postgres no
 * tiene transacciones autónomas—. Por eso además se emite un RAISE WARNING,
 * que SÍ queda en la bitácora del servidor (`docker logs`). Las que se
 * permiten sí quedan en la tabla.
 *
 * `cash_reconciliations` NO se protege a propósito: close() las borra y las
 * reinserta en cada cierre, por diseño. Bloquearlo rompería el cierre.
 */
return new class extends Migration
{
    public function up(): void
    {
        if (! Schema::hasTable('cash_movements')) return;

        if (! Schema::hasTable('cash_deletion_log')) {
            Schema::create('cash_deletion_log', function ($t) {
                $t->id();
                $t->string('tabla', 40);
                $t->unsignedBigInteger('registro_id')->nullable();
                $t->unsignedBigInteger('cash_session_id')->nullable();
                $t->string('estado_sesion', 30)->nullable();
                $t->json('fila_json')->nullable();
                $t->string('usuario_bd', 80)->nullable();
                $t->string('aplicacion', 120)->nullable();
                $t->boolean('bloqueado')->default(false);
                $t->timestamp('created_at')->nullable();
                $t->index(['tabla', 'registro_id']);
            });
        }

        DB::unprepared(<<<'SQL'
CREATE OR REPLACE FUNCTION pjg_proteger_cash_movements() RETURNS trigger AS $fn$
DECLARE estado text;
BEGIN
    SELECT status INTO estado FROM cash_sessions WHERE id = OLD.cash_session_id;
    estado := COALESCE(estado, '(sin sesion)');

    INSERT INTO cash_deletion_log
        (tabla, registro_id, cash_session_id, estado_sesion, fila_json,
         usuario_bd, aplicacion, bloqueado, created_at)
    VALUES ('cash_movements', OLD.id, OLD.cash_session_id, estado, to_jsonb(OLD),
            current_user, COALESCE(current_setting('application_name', true), ''),
            estado = 'closed', now());

    IF estado = 'closed' THEN
        RAISE WARNING 'pjg: RECHAZADO borrado de cash_movements #% (caja % CERRADA) por % desde %',
            OLD.id, OLD.cash_session_id, current_user,
            COALESCE(current_setting('application_name', true), '?');
        RAISE EXCEPTION
            'cash_movements #% pertenece a la caja % que ya esta CERRADA: borrarlo dejaria su arqueo sin poder reconstruirse. Si de verdad hace falta, reabre la caja primero.',
            OLD.id, OLD.cash_session_id;
    END IF;
    RETURN OLD;
END;
$fn$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS pjg_trg_proteger_cash_movements ON cash_movements;
CREATE TRIGGER pjg_trg_proteger_cash_movements
    BEFORE DELETE ON cash_movements
    FOR EACH ROW EXECUTE FUNCTION pjg_proteger_cash_movements();

CREATE OR REPLACE FUNCTION pjg_proteger_cash_sessions() RETURNS trigger AS $fn$
BEGIN
    RAISE WARNING 'pjg: RECHAZADO borrado de cash_sessions #% (estado %) por %',
        OLD.id, OLD.status, current_user;
    RAISE EXCEPTION
        'cash_sessions #% no se borra: el CASCADE se llevaria sus movimientos y su arqueo por delante. La aplicacion nunca borra turnos.',
        OLD.id;
END;
$fn$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS pjg_trg_proteger_cash_sessions ON cash_sessions;
CREATE TRIGGER pjg_trg_proteger_cash_sessions
    BEFORE DELETE ON cash_sessions
    FOR EACH ROW EXECUTE FUNCTION pjg_proteger_cash_sessions();
SQL);
    }

    public function down(): void
    {
        DB::unprepared(<<<'SQL'
DROP TRIGGER IF EXISTS pjg_trg_proteger_cash_movements ON cash_movements;
DROP TRIGGER IF EXISTS pjg_trg_proteger_cash_sessions ON cash_sessions;
DROP FUNCTION IF EXISTS pjg_proteger_cash_movements();
DROP FUNCTION IF EXISTS pjg_proteger_cash_sessions();
SQL);
        // cash_deletion_log NO se borra: es la prueba de lo que paso.
    }
};
