<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * Esquema del módulo de mantenimiento INNOMAX (sedes, equipos, incidencias,
 * mantenimientos y proyectos).
 *
 * Todas las tablas llevan company_id indexado porque el sistema es multi-tenant
 * por empresa y buena parte de las consultas de este módulo se harán con
 * DB::table() (reportes, contadores del tablero). DB::table() NO aplica el
 * scope de Eloquent, así que el company_id se filtra a mano en cada consulta y
 * el índice es lo que evita que ese filtro cueste un seq scan.
 *
 * POR QUÉ innomax_bot_sesiones
 * ---------------------------
 * El webhook de WhatsApp que ya existe (AvisosController@entrante) es SIN
 * ESTADO: recibe el mensaje, lo guarda en whatsapp_inbox, busca una palabra
 * suelta y termina. No recuerda nada del número que escribió, así que cada
 * mensaje llega como si fuera el primero. Eso alcanza para un comando de una
 * sola palabra, pero es justo la pieza que hoy impide un bot conversacional:
 * no se puede preguntar «¿en qué sede?» y entender que la respuesta siguiente
 * («Miraflores») pertenece a esa pregunta, porque cuando llega ya no queda
 * memoria de que se preguntó.
 *
 * Esta tabla es esa memoria: guarda por (empresa, número) el paso del diálogo
 * y el contexto acumulado. Va en base de datos y no en la sesión HTTP ni en
 * memoria del proceso porque el webhook es stateless por diseño (cada llamada
 * puede caer en otro worker o en otro contenedor, y el backend se reinicia en
 * cada deploy); una conversación a medias tiene que sobrevivir a eso.
 *
 * POR QUÉ UNIQUE (company_id, numero) EN LOS TICKETS
 * -------------------------------------------------
 * El correlativo INC-AAAA-NNNN se ve como algo que se calcula con MAX(numero)+1,
 * y bajo concurrencia eso DUPLICA: dos incidencias que entran a la vez (un
 * WhatsApp y alguien creándola desde la web) leen el mismo MAX y ambas escriben
 * el mismo número, porque entre el SELECT y el INSERT no hay nada que las
 * ordene. El UNIQUE mueve la garantía a la base de datos: la segunda inserción
 * revienta y el código reintenta con el siguiente correlativo, en vez de
 * quedarse con dos tickets INC-2026-0042 y un cliente al que se le pierde el
 * reclamo. Es único POR EMPRESA, no global, para que cada tenant tenga su
 * propia serie empezando en 1.
 *
 * POR QUÉ `codigo` EN LOS CATÁLOGOS
 * ---------------------------------
 * Sedes, sistemas, equipos y proyectos llevan un código corto único por
 * empresa porque es la única clave natural estable que tienen: el seeder de
 * demo y cualquier importación posterior hacen updateOrInsert contra él. Sin
 * esa columna la clave se reduce a company_id y una carga de 340 equipos
 * colapsa en una sola fila que se pisa a sí misma 340 veces.
 */
return new class extends Migration
{
    public function up(): void
    {
        // Sedes del cliente (un mismo cliente suele tener varios locales y el
        // técnico necesita saber a cuál va). cliente_id es FK lógica a customers
        // y queda nullable porque una sede puede registrarse antes de tener
        // ficha de cliente cerrada.
        if (! Schema::hasTable('innomax_sedes')) {
            Schema::create('innomax_sedes', function (Blueprint $t) {
                $t->id();
                $t->unsignedBigInteger('company_id')->index();
                $t->unsignedBigInteger('cliente_id')->nullable()->index();

                $t->string('codigo', 32)->nullable();
                $t->string('nombre', 160);
                $t->string('direccion', 255)->nullable();
                $t->string('distrito', 120)->nullable();

                // Provincia y departamento aparte del distrito: las sedes
                // industriales están en Supe o Malabrigo, donde el distrito no
                // dice nada y el técnico necesita saber a qué región viaja.
                $t->string('provincia', 120)->nullable();
                $t->string('departamento', 120)->nullable();

                $t->boolean('activo')->default(true)->index();
                $t->timestamps();

                $t->unique(['company_id', 'codigo'], 'innomax_sedes_company_codigo_unique');
            });
        }

        // Catálogo de sistemas (CCTV, contra incendios, control de acceso,
        // redes/fibra, UPS/energía). Es tabla y no un enum en código porque
        // cada empresa atiende un mix distinto y lo administra sin deploy.
        // Se crea vacía: los valores los siembra el seeder, aquí no se inventa
        // data de ningún tenant.
        if (! Schema::hasTable('innomax_sistemas')) {
            Schema::create('innomax_sistemas', function (Blueprint $t) {
                $t->id();
                $t->unsignedBigInteger('company_id')->index();

                $t->string('codigo', 32)->nullable();
                $t->string('nombre', 120);
                $t->string('icono', 16)->nullable();

                // Manda el orden de la lista en el bot y en el tablero; sin él
                // el menú de WhatsApp cambiaría de orden entre consultas y el
                // cliente que responde «2» elegiría otra cosa.
                $t->integer('orden')->default(0);

                $t->boolean('activo')->default(true)->index();
                $t->timestamps();

                $t->unique(['company_id', 'codigo'], 'innomax_sistemas_company_codigo_unique');
            });
        }

        // Equipos instalados. La serie no es única a propósito: viene dictada
        // por el cliente o leída de una etiqueta borrosa y a veces se repite o
        // llega vacía; un UNIQUE aquí bloquearía el alta del inventario real.
        if (! Schema::hasTable('innomax_equipos')) {
            Schema::create('innomax_equipos', function (Blueprint $t) {
                $t->id();
                $t->unsignedBigInteger('company_id')->index();
                $t->unsignedBigInteger('sede_id')->nullable()->index();
                $t->unsignedBigInteger('sistema_id')->nullable()->index();

                // Código de placa (CAL-CAM-007): es lo que el técnico lee en
                // campo y la clave con que se recarga el inventario, a
                // diferencia de la serie, que puede venir repetida o vacía.
                $t->string('codigo', 32)->nullable();

                $t->string('nombre', 160);
                $t->string('marca', 120)->nullable();
                $t->string('modelo', 120)->nullable();
                $t->string('serie', 120)->nullable();

                $t->date('instalado_at')->nullable();

                $t->boolean('activo')->default(true)->index();
                $t->timestamps();

                $t->unique(['company_id', 'codigo'], 'innomax_equipos_company_codigo_unique');
            });
        }

        // Incidencias.
        if (! Schema::hasTable('innomax_tickets')) {
            Schema::create('innomax_tickets', function (Blueprint $t) {
                $t->id();
                $t->unsignedBigInteger('company_id')->index();

                // Correlativo visible INC-AAAA-NNNN: es lo que el cliente cita
                // por WhatsApp, por eso se guarda como texto y no se deriva del
                // id (el id salta entre tenants y no se puede dictar por voz).
                $t->string('numero', 24);

                $t->unsignedBigInteger('cliente_id')->nullable()->index();
                $t->unsignedBigInteger('sede_id')->nullable()->index();
                $t->unsignedBigInteger('sistema_id')->nullable()->index();
                $t->unsignedBigInteger('equipo_id')->nullable()->index();

                $t->string('falla', 200)->nullable();
                $t->text('descripcion')->nullable();

                // pendiente | evaluacion | proceso | resuelta
                // Ojo: 'resuelta' es el estado terminal que usa el panel
                // (InnomaxController::ESTADO_CERRADO); un 'resuelto' en
                // masculino se cuenta como incidencia ABIERTA en los KPIs.
                $t->string('estado', 20)->default('pendiente')->index();

                // baja | media | alta. 'media' es el default para que el
                // ticket que entra por el bot y el que se crea a mano caigan
                // en el mismo escalón y el panel no muestre dos vocabularios.
                $t->string('prioridad', 20)->default('media')->index();

                // De dónde entró: whatsapp | web | manual. Sirve para saber si
                // el bot está resolviendo altas o si todo sigue entrando a mano.
                $t->string('canal', 20)->default('manual')->index();

                // Número que reportó por WhatsApp. Se guarda aunque haya
                // cliente_id porque el que reporta suele ser el vigilante del
                // local, no el contacto de la ficha, y es a él a quien hay que
                // responder.
                $t->string('numero_origen', 20)->nullable()->index();

                $t->string('tecnico', 120)->nullable();

                $t->timestamp('abierto_at')->nullable();
                $t->timestamp('cerrado_at')->nullable();
                $t->timestamps();

                // Ver cabecera: la unicidad la garantiza la BD, no un MAX()+1.
                $t->unique(['company_id', 'numero'], 'innomax_tickets_company_numero_unique');
            });
        }

        // Evidencias del ticket (lo que el cliente manda por WhatsApp: foto del
        // equipo, video del ruido, nota de voz). Cuelgan del ticket y no llevan
        // company_id propio porque el ticket ya lo acota y duplicarlo abriría la
        // puerta a que se desincronicen.
        if (! Schema::hasTable('innomax_ticket_evidencias')) {
            Schema::create('innomax_ticket_evidencias', function (Blueprint $t) {
                $t->id();
                $t->unsignedBigInteger('ticket_id')->index();

                // imagen | video | audio | documento
                $t->string('tipo', 20)->default('imagen');

                // Ruta en el almacenamiento (MinIO/disk), no el binario: meter
                // videos de WhatsApp en la tabla haría impagable cualquier dump.
                $t->string('ruta', 500);
                $t->string('mime', 120)->nullable();
                $t->unsignedBigInteger('tamano')->nullable();

                // Pie de foto: lo que el cliente escribió junto al adjunto, o
                // la nota del técnico al subirla. Sin él una galería de doce
                // fotos de rack es indistinguible.
                $t->string('descripcion', 255)->nullable();

                // Id del medio en WhatsApp: llave natural contra duplicados
                // cuando el webhook se reintenta y reenvía la misma foto.
                $t->string('wa_id', 120)->nullable()->index();

                $t->timestamps();
            });
        }

        // Bitácora de cambios de estado del ticket.
        //
        // Es tabla propia y no un campo "última nota" porque lo que sustenta el
        // SLA frente al cliente es la secuencia completa (cuándo se recibió,
        // cuándo se evaluó, cuándo se cerró); con una sola nota cada cambio
        // borra la prueba del anterior. Lleva company_id propio —aunque el
        // ticket ya acota— porque el panel la consulta sin pasar por el ticket
        // y un filtro por ticket_id suelto cruzaría empresas.
        if (! Schema::hasTable('innomax_ticket_historial')) {
            Schema::create('innomax_ticket_historial', function (Blueprint $t) {
                $t->id();
                $t->unsignedBigInteger('company_id')->index();
                $t->unsignedBigInteger('ticket_id')->index();

                $t->string('estado_anterior', 20)->nullable();
                $t->string('estado_nuevo', 20);
                $t->text('nota')->nullable();

                // Nombre del usuario, no su id: el histórico tiene que seguir
                // siendo legible cuando esa cuenta se dé de baja.
                $t->string('usuario', 120)->nullable();

                $t->timestamps();
            });
        }

        // Mantenimientos programados y ejecutados.
        if (! Schema::hasTable('innomax_mantenimientos')) {
            Schema::create('innomax_mantenimientos', function (Blueprint $t) {
                $t->id();
                $t->unsignedBigInteger('company_id')->index();
                $t->unsignedBigInteger('cliente_id')->nullable()->index();
                $t->unsignedBigInteger('sede_id')->nullable()->index();
                $t->unsignedBigInteger('sistema_id')->nullable()->index();
                $t->unsignedBigInteger('equipo_id')->nullable()->index();

                // preventivo | correctivo
                $t->string('tipo', 20)->default('preventivo')->index();

                $t->string('descripcion', 255)->nullable();

                // Fecha comprometida vs. fecha real: separadas a propósito, es
                // la única forma de medir cumplimiento (si se sobrescribiera una
                // sola fecha, todo mantenimiento parecería puntual).
                $t->date('programado_para')->nullable()->index();
                $t->timestamp('realizado_at')->nullable();

                $t->string('tecnico', 120)->nullable();
                $t->string('informe_ruta', 500)->nullable();
                $t->string('estado', 20)->default('programado')->index();

                // Marca de que ya se envió el recordatorio de los 11 meses. Es
                // un booleano persistido y no un cálculo por fecha porque el
                // cron corre a diario: sin la marca el cliente recibiría el
                // mismo aviso todos los días de ese mes.
                $t->boolean('avisado_11m')->default(false)->index();

                $t->timestamps();
            });
        }

        // Proyectos entregados. entregado_at es el disparador del recordatorio
        // de los 11 meses (se avisa un mes antes de que venza la garantía de
        // 12, que es cuando todavía da tiempo a agendar la revisión); mientras
        // sea null el proyecto no entra en ese cálculo.
        if (! Schema::hasTable('innomax_proyectos')) {
            Schema::create('innomax_proyectos', function (Blueprint $t) {
                $t->id();
                $t->unsignedBigInteger('company_id')->index();
                $t->unsignedBigInteger('cliente_id')->nullable()->index();
                $t->unsignedBigInteger('sede_id')->nullable()->index();

                $t->string('codigo', 32)->nullable();
                $t->string('nombre', 200);
                $t->text('descripcion')->nullable();

                $t->date('entregado_at')->nullable()->index();

                // Cuándo se avisó, no si se avisó: además de no repetir el
                // envío deja auditable la fecha exacta ante el cliente que
                // reclama «nadie me avisó».
                $t->timestamp('aviso_entrega_at')->nullable();
                $t->timestamp('aviso_11m_at')->nullable();

                $t->timestamps();

                $t->unique(['company_id', 'codigo'], 'innomax_proyectos_company_codigo_unique');
            });
        }

        // Estado del bot conversacional por número (ver cabecera).
        if (! Schema::hasTable('innomax_bot_sesiones')) {
            Schema::create('innomax_bot_sesiones', function (Blueprint $t) {
                $t->id();
                $t->unsignedBigInteger('company_id')->index();

                $t->string('numero', 20);

                // Paso del diálogo en el que quedó el número (menu, sede,
                // sistema, descripcion…). Texto y no entero para poder añadir
                // pasos nuevos sin renumerar las sesiones vivas.
                $t->string('paso', 40)->default('inicio');

                // Contexto acumulado (respuestas previas, ticket en curso) como
                // JSON en text: cada flujo guarda claves distintas y columnas
                // fijas obligarían a migrar cada vez que cambie el guion.
                $t->text('contexto')->nullable();

                // Sin caducidad, quien escribe hoy y abandona reaparecería
                // mañana a mitad del formulario contestando a una pregunta que
                // ya no recuerda. El drenaje limpia lo vencido.
                $t->timestamp('expira_at')->nullable()->index();

                $t->timestamps();

                // Una sola conversación viva por número dentro de la empresa:
                // el webhook hace updateOrCreate contra esta llave y así dos
                // mensajes seguidos del mismo número no abren dos sesiones que
                // se pisen entre sí.
                $t->unique(['company_id', 'numero'], 'innomax_bot_sesiones_company_numero_unique');
            });
        }

        $this->ponerseAlDia();
    }

    /**
     * Columnas añadidas después del primer corte de esta migración.
     *
     * Los bloques de arriba solo corren si la tabla NO existe, así que una
     * instancia que ya ejecutó la versión anterior del fichero se quedaría sin
     * ellas y el panel reventaría con "column does not exist". Cada add va con
     * su guarda de hasColumn para que esto sea reejecutable.
     */
    private function ponerseAlDia(): void
    {
        $pendientes = [
            'innomax_sedes' => [
                'codigo'       => fn (Blueprint $t) => $t->string('codigo', 32)->nullable(),
                'provincia'    => fn (Blueprint $t) => $t->string('provincia', 120)->nullable(),
                'departamento' => fn (Blueprint $t) => $t->string('departamento', 120)->nullable(),
            ],
            'innomax_sistemas' => [
                'codigo' => fn (Blueprint $t) => $t->string('codigo', 32)->nullable(),
            ],
            'innomax_equipos' => [
                'codigo' => fn (Blueprint $t) => $t->string('codigo', 32)->nullable(),
            ],
            'innomax_tickets' => [
                'equipo_id' => fn (Blueprint $t) => $t->unsignedBigInteger('equipo_id')->nullable()->index(),
            ],
            'innomax_ticket_evidencias' => [
                'descripcion' => fn (Blueprint $t) => $t->string('descripcion', 255)->nullable(),
            ],
            'innomax_mantenimientos' => [
                'cliente_id'  => fn (Blueprint $t) => $t->unsignedBigInteger('cliente_id')->nullable()->index(),
                'sistema_id'  => fn (Blueprint $t) => $t->unsignedBigInteger('sistema_id')->nullable()->index(),
                'equipo_id'   => fn (Blueprint $t) => $t->unsignedBigInteger('equipo_id')->nullable()->index(),
                'descripcion' => fn (Blueprint $t) => $t->string('descripcion', 255)->nullable(),
            ],
            'innomax_proyectos' => [
                'codigo'  => fn (Blueprint $t) => $t->string('codigo', 32)->nullable(),
                'sede_id' => fn (Blueprint $t) => $t->unsignedBigInteger('sede_id')->nullable()->index(),
            ],
        ];

        foreach ($pendientes as $tabla => $columnas) {
            if (! Schema::hasTable($tabla)) continue;

            Schema::table($tabla, function (Blueprint $t) use ($tabla, $columnas) {
                foreach ($columnas as $columna => $definir) {
                    if (! Schema::hasColumn($tabla, $columna)) $definir($t);
                }
            });
        }
    }

    public function down(): void
    {
        // Orden inverso al alta: las evidencias antes que los tickets, por si
        // alguna instancia les llegara a poner FK real.
        Schema::dropIfExists('innomax_bot_sesiones');
        Schema::dropIfExists('innomax_proyectos');
        Schema::dropIfExists('innomax_mantenimientos');
        Schema::dropIfExists('innomax_ticket_historial');
        Schema::dropIfExists('innomax_ticket_evidencias');
        Schema::dropIfExists('innomax_tickets');
        Schema::dropIfExists('innomax_equipos');
        Schema::dropIfExists('innomax_sistemas');
        Schema::dropIfExists('innomax_sedes');
    }
};
