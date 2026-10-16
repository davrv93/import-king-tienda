<?php

namespace App\Support;

use Illuminate\Database\PostgresConnection;

/**
 * Conexión de PostgreSQL que devuelve el constructor de esquema memorizado.
 * Se instala desde AppServiceProvider con Connection::resolverFor('pgsql', ...).
 */
class ConexionPostgresMemorizada extends PostgresConnection
{
    public function getSchemaBuilder()
    {
        if (is_null($this->schemaGrammar)) {
            $this->useDefaultSchemaGrammar();
        }
        return new ConstructorEsquemaMemorizado($this);
    }
}
