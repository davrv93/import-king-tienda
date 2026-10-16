<?php

namespace App\Support;

use Illuminate\Database\Schema\PostgresBuilder;

/**
 * Memoriza la introspección del esquema durante la petición.
 *
 * El código de este proyecto consulta el esquema antes de escribir casi cualquier
 * columna opcional: hay más de mil llamadas a Schema::hasColumn() y setecientas a
 * Schema::hasTable() repartidas por los controladores. Cada una de ellas era una
 * consulta al catálogo de PostgreSQL. Registrar una venta con varias líneas y
 * varios lotes disparaba cientos.
 *
 * Aquí se resuelve una sola vez por tabla y por petición. No hace falta tocar
 * ninguna de esas mil llamadas: siguen escritas igual y siguen devolviendo lo
 * mismo, solo que sin volver a preguntar a la base.
 *
 * El proyecto corre sobre PHP-FPM clásico, sin Octane ni Swoole, así que estas
 * estáticas nacen y mueren con cada petición. Aun así se expone olvidar() para
 * los comandos de consola largos y para después de migrar.
 */
class ConstructorEsquemaMemorizado extends PostgresBuilder
{
    /** @var array<string,array<int,string>> */
    protected static array $columnas = [];

    /** @var array<string,bool> */
    protected static array $tablas = [];

    /** @var array<string,array<int,string>> */
    protected static array $enMinusculas = [];

    public function getColumnListing($table)
    {
        $clave = $this->clave($table);
        if (! array_key_exists($clave, static::$columnas)) {
            static::$columnas[$clave] = parent::getColumnListing($table);
        }
        return static::$columnas[$clave];
    }

    public function hasColumn($table, $column)
    {
        $clave = $this->clave($table);
        if (! array_key_exists($clave, static::$enMinusculas)) {
            static::$enMinusculas[$clave] = array_map('strtolower', $this->getColumnListing($table));
        }
        return in_array(strtolower($column), static::$enMinusculas[$clave], true);
    }

    public function hasColumns($table, array $columns)
    {
        foreach ($columns as $column) {
            if (! $this->hasColumn($table, $column)) return false;
        }
        return true;
    }

    public function hasTable($table)
    {
        $clave = $this->clave($table);
        if (! array_key_exists($clave, static::$tablas)) {
            static::$tablas[$clave] = parent::hasTable($table);
        }
        return static::$tablas[$clave];
    }

    /**
     * Cualquier cambio de estructura invalida lo memorizado.
     * Se llama desde los métodos que crean, alteran o borran tablas.
     */
    public static function olvidar(): void
    {
        static::$columnas = [];
        static::$tablas = [];
        static::$enMinusculas = [];
    }

    public function create($table, \Closure $callback)
    {
        static::olvidar();
        parent::create($table, $callback);
    }

    public function table($table, \Closure $callback)
    {
        static::olvidar();
        parent::table($table, $callback);
    }

    public function drop($table)
    {
        static::olvidar();
        parent::drop($table);
    }

    public function dropIfExists($table)
    {
        static::olvidar();
        parent::dropIfExists($table);
    }

    public function rename($from, $to)
    {
        static::olvidar();
        parent::rename($from, $to);
    }

    private function clave(string $table): string
    {
        return $this->connection->getName() . '|' . $table;
    }
}
