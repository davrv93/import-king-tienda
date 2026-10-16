<?php
use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Principio Activo y Patología como CATÁLOGOS NORMALIZADOS (tablas propias),
 * tenant-scoped, ligados al producto por FK — mismo patrón que `categories`.
 *
 * Antes vivían solo como texto libre en products.chemical_compound /
 * products.therapeutic_group. Esas columnas de texto se conservan (varias
 * vistas y el import legacy las leen), pero ahora la fuente normalizada es la
 * tabla + FK. El import puebla ambas: el id (fuente de verdad) y el texto
 * (compatibilidad).
 *
 * Idempotente: guardas hasTable / hasColumn / IF NOT EXISTS en cada paso.
 *
 * Sobre los candados en `products` (por eso esta migración es distinta):
 *
 *   1. Postgres NO crea índice al declarar una FK. Sin él, el conteo por
 *      catálogo de PrincipioActivoController@index (GROUP BY sobre el FK)
 *      recorre products entera en cada carga de la vista. Se crean a mano.
 *   2. `ALTER TABLE ... ADD FOREIGN KEY` toma SHARE ROW EXCLUSIVE y valida
 *      la tabla completa antes de soltar el candado: con tráfico encima, el
 *      POS se queda esperando. Se añade la constraint NOT VALID (instantánea,
 *      solo bloquea el DDL) y se valida después con VALIDATE CONSTRAINT, que
 *      toma SHARE UPDATE EXCLUSIVE y deja pasar lecturas y escrituras.
 *
 * Para que (2) sirva de algo, los dos statements NO pueden compartir
 * transacción — si no, los candados se acumulan hasta el commit y volvemos al
 * punto de partida. De ahí `$withinTransaction = false`. Es seguro porque cada
 * paso está guardado y la migración se puede reintentar tal cual.
 */
class CreatePrincipioActivoPatologiaTables extends Migration
{
    /** Ver cabecera: NOT VALID + VALIDATE solo liberan candados fuera de transacción. */
    public $withinTransaction = false;

    /** [columna del producto, tabla del catálogo] */
    private const LINKS = [
        ['principio_activo_id', 'principios_activos'],
        ['patologia_id',        'patologias'],
    ];

    public function up()
    {
        foreach (['principios_activos', 'patologias'] as $tabla) {
            if (Schema::hasTable($tabla)) continue;
            Schema::create($tabla, function (Blueprint $table) {
                $table->bigIncrements('id');
                $table->unsignedBigInteger('company_id')->nullable();
                $table->string('name');
                $table->string('code')->nullable();          // id del catálogo de origen (Selectech)
                $table->text('description')->nullable();
                $table->timestamps();
                $table->index(['company_id', 'name']);
            });
        }

        if (! Schema::hasTable('products')) return;

        // ── Columnas ─────────────────────────────────────────────────────────
        Schema::table('products', function (Blueprint $table) {
            if (! Schema::hasColumn('products', 'principio_activo_id')) {
                $table->unsignedBigInteger('principio_activo_id')->nullable()->after('chemical_compound');
            }
            if (! Schema::hasColumn('products', 'patologia_id')) {
                $table->unsignedBigInteger('patologia_id')->nullable()->after('therapeutic_group');
            }
        });

        // ── Índices y claves foráneas ────────────────────────────────────────
        foreach (self::LINKS as [$col, $tabla]) {
            if (! Schema::hasColumn('products', $col)) continue;
            $this->crearIndice($col);
            $this->crearForanea($col, $tabla);
        }
    }

    /** Índice del FK — Postgres no lo crea solo. */
    private function crearIndice(string $col): void
    {
        $nombre = "products_{$col}_index";
        if ($this->esPostgres()) {
            DB::statement("CREATE INDEX IF NOT EXISTS {$nombre} ON products ({$col})");
            return;
        }
        if (! $this->indiceExiste($nombre)) {
            Schema::table('products', fn (Blueprint $t) => $t->index($col, $nombre));
        }
    }

    /**
     * FK en dos tiempos sobre Postgres: NOT VALID (instantánea) y VALIDATE
     * aparte, para no bloquear las escrituras de products mientras se valida.
     */
    private function crearForanea(string $col, string $tabla): void
    {
        $nombre = "products_{$col}_foreign";
        if ($this->foraneaExiste($nombre)) return;

        if (! $this->esPostgres()) {
            Schema::table('products', function (Blueprint $t) use ($col, $tabla, $nombre) {
                $t->foreign($col, $nombre)->references('id')->on($tabla)->onDelete('set null');
            });
            return;
        }

        DB::statement("
            ALTER TABLE products
            ADD CONSTRAINT {$nombre} FOREIGN KEY ({$col})
            REFERENCES {$tabla} (id) ON DELETE SET NULL
            NOT VALID
        ");
        DB::statement("ALTER TABLE products VALIDATE CONSTRAINT {$nombre}");
    }

    private function esPostgres(): bool
    {
        return DB::connection()->getDriverName() === 'pgsql';
    }

    private function foraneaExiste(string $nombre): bool
    {
        if (! $this->esPostgres()) {
            return false; // el schema builder revienta si ya existe; en sqlite no aplica
        }
        return DB::table('pg_constraint')->where('conname', $nombre)->exists();
    }

    private function indiceExiste(string $nombre): bool
    {
        if (! $this->esPostgres()) return false;
        return DB::table('pg_indexes')->where('indexname', $nombre)->exists();
    }

    public function down()
    {
        if (Schema::hasTable('products')) {
            foreach (self::LINKS as [$col, $_]) {
                if (! Schema::hasColumn('products', $col)) continue;
                if ($this->esPostgres()) {
                    DB::statement("ALTER TABLE products DROP CONSTRAINT IF EXISTS products_{$col}_foreign");
                    DB::statement("DROP INDEX IF EXISTS products_{$col}_index");
                } else {
                    try { Schema::table('products', fn (Blueprint $t) => $t->dropForeign("products_{$col}_foreign")); } catch (\Throwable $e) {}
                    try { Schema::table('products', fn (Blueprint $t) => $t->dropIndex("products_{$col}_index")); } catch (\Throwable $e) {}
                }
                Schema::table('products', fn (Blueprint $t) => $t->dropColumn($col));
            }
        }
        Schema::dropIfExists('principios_activos');
        Schema::dropIfExists('patologias');
    }
}
