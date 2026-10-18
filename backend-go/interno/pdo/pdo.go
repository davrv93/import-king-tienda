// Package pdo lee filas de Postgres y las entrega con los MISMOS tipos que les
// da pdo_pgsql en PHP 8.3, que es lo que serializa Laravel cuando un
// controlador devuelve `DB::table(...)->get()` tal cual.
//
// Medido contra el PHP de Import King (GET /api/products, 18-10-2026):
//
//	bigint / integer / smallint  → número          ("id": 1)
//	boolean                      → true / false    ("fefo": true)
//	numeric                      → CADENA          ("cost": "0.00", "lots_stock": "3.000")
//	json / jsonb                 → CADENA          ("atributos": "{\"ml\": 100, …}")
//	timestamp                    → CADENA          ("2026-10-16 11:19:58")
//	date                         → CADENA          ("2026-10-16")
//	todo lo demás                → CADENA
//
// La forma fácil de acertar con todo eso no es convertir tipo a tipo desde el
// formato binario de pgx: es pedirle a Postgres el formato TEXTO, que es el
// que recibe libpq —y por tanto PDO—, y convertir sólo lo que PDO convierte
// (enteros y booleanos). Así un `numeric(12,3)` sale "3.000" y no 3, y un
// `jsonb` sale con el mismo espaciado que pinta Postgres.
//
// float4/float8: PHP 8.3 los devuelve como cadena (8.4 los pasa a float). Las
// tablas que se portan no tienen ninguno; si aparece uno, sale cadena, que es
// lo que hace el PHP que corre hoy.
package pdo

import (
	"context"
	"fmt"
	"strconv"

	"github.com/jackc/pgx/v5"

	"importking/backend-go/interno/php"
)

// Consultador es lo mínimo de pgxpool.Pool o pgx.Tx que hace falta.
type Consultador interface {
	Query(ctx context.Context, sql string, args ...any) (pgx.Rows, error)
}

const (
	oidBool = 16
	oidInt8 = 20
	oidInt2 = 21
	oidInt4 = 23
)

// Filas ejecuta la consulta y devuelve cada fila como un arreglo ordenado de
// PHP (el `stdClass` que devuelve el query builder), columna por columna y en
// el orden del SELECT. Si dos columnas se llaman igual gana la última, igual
// que en PDO::FETCH_OBJ.
func Filas(ctx context.Context, c Consultador, sql string, args ...any) ([]*php.Arreglo, error) {
	todos := append([]any{pgx.QueryResultFormats{pgx.TextFormatCode}}, args...)
	filas, err := c.Query(ctx, sql, todos...)
	if err != nil {
		return nil, err
	}
	defer filas.Close()

	campos := filas.FieldDescriptions()
	var salida []*php.Arreglo
	for filas.Next() {
		crudos := filas.RawValues()
		obj := php.NuevoArreglo()
		for i, campo := range campos {
			v, err := convertir(campo.DataTypeOID, crudos[i])
			if err != nil {
				return nil, fmt.Errorf("pdo: columna %s: %w", campo.Name, err)
			}
			obj.Poner(campo.Name, v)
		}
		salida = append(salida, obj)
	}
	return salida, filas.Err()
}

// Fila es Filas para una sola fila (`->first()`); nil si no hay ninguna.
func Fila(ctx context.Context, c Consultador, sql string, args ...any) (*php.Arreglo, error) {
	todas, err := Filas(ctx, c, sql, args...)
	if err != nil || len(todas) == 0 {
		return nil, err
	}
	return todas[0], nil
}

func convertir(oid uint32, crudo []byte) (any, error) {
	if crudo == nil {
		return nil, nil
	}
	switch oid {
	case oidBool:
		return len(crudo) > 0 && crudo[0] == 't', nil
	case oidInt2, oidInt4, oidInt8:
		n, err := strconv.ParseInt(string(crudo), 10, 64)
		if err != nil {
			return nil, err
		}
		return n, nil
	}
	return string(crudo), nil
}
