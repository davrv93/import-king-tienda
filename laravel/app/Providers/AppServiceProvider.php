<?php
namespace App\Providers;

use App\Support\ConexionPostgresMemorizada;
use Illuminate\Database\Connection;
use Illuminate\Support\ServiceProvider;

class AppServiceProvider extends ServiceProvider
{
    public function register()
    {
        // Las conexiones de PostgreSQL devuelven un constructor de esquema que
        // memoriza hasTable() y hasColumn() durante la petición. El código hace
        // más de mil de esas comprobaciones y cada una era una consulta al
        // catálogo. Ver App\Support\EsquemaMemorizado.
        Connection::resolverFor('pgsql', function ($connection, $database, $prefix, $config) {
            return new ConexionPostgresMemorizada($connection, $database, $prefix, $config);
        });
    }

    public function boot() {}
}
