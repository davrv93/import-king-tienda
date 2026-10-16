#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Construye la base DuckDB del asistente de diagnóstico PjgFactSalud.

Idempotente: solo reconstruye si algún CSV fuente es más nuevo que el .duckdb.

CAMBIO v4: search_norm solo indexa campos CLÍNICOS.
  Los campos de seguridad/omisión (regex_omitir_*, grupos_riesgo, etc.)
  NO entran en search_norm para que no contaminen el scoring clínico.

Uso:
  python build_diagnostic_duckdb.py \
    --csv consultas_frecuentes_botica.csv \
    --extra-csv dataset_top_100_enfermedades_peru_nlp.csv \
    --catalog-csv catalogo_productos_digemid.csv \
    --db farmacia_diagnostics.duckdb
"""
import argparse, os, sys, time
from typing import List

try:
    import duckdb
except Exception as exc:
    print(f"DuckDB no instalado: {exc}", file=sys.stderr)
    sys.exit(2)

# ── Solo campos CLÍNICOS para search_norm ─────────────────────────────────────
# Los campos de seguridad (regex_omitir_*, grupos_riesgo, etc.) quedan
# disponibles en la tabla para la capa de safety, pero NO en search_norm.
CLINICAL_SEARCH_COLUMNS = [
    'diagnostico_presuntivo',
    'medicamento_sugerido',
    'pregunta_tamizaje',
    'variacion_1_formal',
    'variacion_2_informal',
    'variacion_3_typos',
    'variacion_4_corta',
    'variacion_5_larga',
    'consulta_ejemplo',
    'regex_1',
    'regex_2',
    'regex_3',
    'regex_4',
    'regex_5',
]

# Columnas que DEBEN existir en el CSV principal
REQUIRED_COLUMNS = CLINICAL_SEARCH_COLUMNS + ['necesita_receta']


def sql_quote(name: str) -> str:
    return '"' + name.replace('"', '""') + '"'


def existing_files(paths: List[str]) -> List[str]:
    return [p for p in paths if p and os.path.isfile(p)]


def needs_rebuild(sources: List[str], db_path: str, force: bool) -> bool:
    if force or not os.path.exists(db_path):
        return True
    db_mtime = os.path.getmtime(db_path)
    return any(os.path.getmtime(p) > db_mtime for p in existing_files(sources))


def normalize_sql(expr: str) -> str:
    """SQL para normalizar texto (minúsculas + sin tildes + sin puntuación)."""
    value = f"lower(coalesce({expr}, ''))"
    replacements = [
        ('á','a'),('é','e'),('í','i'),('ó','o'),('ú','u'),('ü','u'),('ñ','n'),
        ('Á','a'),('É','e'),('Í','i'),('Ó','o'),('Ú','u'),('Ü','u'),('Ñ','n'),
        ('&',' y '),('+', ' mas '),(';',' '),('/',' '),('.',' '),
        (',',' '),('_',' '),('(',' '),(')',' '),('[',' '),(']',' '),
        ('{',' '),('}',' '),('#',' '),('!',' '),('?',' '),('-',' '),
    ]
    for a, b in replacements:
        value = f"replace({value}, '{a}', '{b}')"
    return f"regexp_replace({value}, '\\s+', ' ', 'g')"


def load_csv(con, csv_path: str, first: bool) -> None:
    """Carga un CSV a diagnostic_items (crea la tabla en el primer CSV)."""
    abs_path = os.path.abspath(csv_path)
    con.execute("DROP TABLE IF EXISTS _tmp_incoming")
    con.execute("""
        CREATE TEMP TABLE _tmp_incoming AS
        SELECT *
        FROM read_csv_auto(?, header=true, all_varchar=true,
                           sample_size=-1, ignore_errors=true)
    """, [abs_path])

    # Normalizar BOM en el nombre de la primera columna
    cols = [r[1] for r in con.execute("PRAGMA table_info('_tmp_incoming')").fetchall()]
    for c in cols:
        clean = c.lstrip('\ufeff')
        if clean != c:
            con.execute(f"ALTER TABLE _tmp_incoming RENAME COLUMN {sql_quote(c)} TO {sql_quote(clean)}")

    if first:
        con.execute("CREATE TABLE diagnostic_items AS SELECT * FROM _tmp_incoming")
    else:
        # INSERT BY NAME tolera columnas extra/faltantes entre CSVs
        con.execute("INSERT INTO diagnostic_items BY NAME SELECT * FROM _tmp_incoming")

    con.execute("DROP TABLE IF EXISTS _tmp_incoming")
    n = con.execute("SELECT COUNT(*) FROM diagnostic_items").fetchone()[0]
    print(f"  cargado: {os.path.basename(csv_path)} → {n} filas totales")


def load_catalog(con, catalog_path: str) -> int:
    """Carga el catálogo DIGEMID como tabla separada."""
    con.execute("DROP TABLE IF EXISTS digemid_catalog")
    if not catalog_path or not os.path.isfile(catalog_path):
        return 0

    con.execute("""
        CREATE TABLE digemid_catalog AS
        SELECT *
        FROM read_csv_auto(?, header=true, all_varchar=true,
                           sample_size=-1, ignore_errors=true)
    """, [os.path.abspath(catalog_path)])

    # Agregar search_norm al catálogo
    cat_cols = [r[1] for r in con.execute("PRAGMA table_info('digemid_catalog')").fetchall()]
    if 'search_norm' not in cat_cols:
        concat = " || ' ' || ".join([f"coalesce({sql_quote(c)}, '')" for c in cat_cols])
        con.execute("ALTER TABLE digemid_catalog ADD COLUMN search_norm TEXT")
        con.execute(f"UPDATE digemid_catalog SET search_norm = {normalize_sql(concat)}")

    con.execute("CREATE INDEX IF NOT EXISTS idx_cat_search ON digemid_catalog(num_regsan)")
    n = int(con.execute("SELECT COUNT(*) FROM digemid_catalog").fetchone()[0])
    print(f"  catálogo DIGEMID: {n} productos")
    return n


def main() -> int:
    parser = argparse.ArgumentParser(description="Build PjgFactSalud diagnostic DuckDB")
    parser.add_argument('--csv',         required=True,  help="CSV principal (dataset_farmacia_...)")
    parser.add_argument('--extra-csv',   action='append', default=[], help="CSVs adicionales (puede repetirse)")
    parser.add_argument('--catalog-csv', default='', help="Catálogo DIGEMID")
    parser.add_argument('--db',          required=True, help="Ruta del .duckdb de salida")
    parser.add_argument('--force',       action='store_true', help="Forzar rebuild aunque no haya cambios")
    args = parser.parse_args()

    all_csv = [args.csv] + list(args.extra_csv or [])
    for p in all_csv:
        if not os.path.isfile(p):
            print(f"ERROR: CSV no encontrado: {p}", file=sys.stderr)
            return 1

    source_paths = all_csv + ([args.catalog_csv] if args.catalog_csv else [])

    db_path = os.path.abspath(args.db)
    os.makedirs(os.path.dirname(db_path), exist_ok=True)

    if not needs_rebuild(source_paths, args.db, args.force):
        print(f"Base vigente, sin cambios: {args.db}")
        return 0

    print(f"Construyendo base diagnóstica → {args.db}")
    t0 = time.time()

    for ext in ('', '.wal'):
        if os.path.exists(db_path + ext):
            try: os.remove(db_path + ext)
            except OSError: pass

    con = duckdb.connect(db_path)
    con.execute("PRAGMA threads=4")
    con.execute("DROP TABLE IF EXISTS diagnostic_items")

    # ── Cargar todos los CSVs en diagnostic_items ─────────────────────────────
    for i, csv_path in enumerate(all_csv):
        load_csv(con, csv_path, first=(i == 0))

    # ── Verificar columnas requeridas ─────────────────────────────────────────
    existing_cols = [r[1] for r in con.execute("PRAGMA table_info('diagnostic_items')").fetchall()]
    missing = [c for c in REQUIRED_COLUMNS if c not in existing_cols]
    if missing:
        con.close()
        print(f"ERROR: columnas faltantes en CSV: {missing}", file=sys.stderr)
        return 1

    # ── Agregar fuente_dataset si no existe ───────────────────────────────────
    if 'fuente_dataset' not in existing_cols:
        con.execute("ALTER TABLE diagnostic_items ADD COLUMN fuente_dataset TEXT")
        con.execute("""
            UPDATE diagnostic_items SET fuente_dataset =
              CASE
                WHEN id LIKE 'PERU100-%' THEN 'Top 100 Peru DIGEMID'
                WHEN id LIKE 'CF%'       THEN 'Consultas frecuentes botica'
                ELSE 'Base segura farmacia'
              END
        """)

    # ── Construir search_norm SOLO con campos clínicos ────────────────────────
    # Filtramos por columnas que existen en esta tabla
    clinical_cols = [c for c in CLINICAL_SEARCH_COLUMNS if c in existing_cols]
    concat_expr = " || ' ' || ".join([f"coalesce({sql_quote(c)}, '')" for c in clinical_cols])

    if 'search_norm' not in existing_cols:
        con.execute("ALTER TABLE diagnostic_items ADD COLUMN search_norm TEXT")
    con.execute(f"UPDATE diagnostic_items SET search_norm = {normalize_sql(concat_expr)}")

    # row_tokens = mismo que search_norm (simplificado: el query script tokeniza en Python)
    if 'row_tokens' not in existing_cols:
        con.execute("ALTER TABLE diagnostic_items ADD COLUMN row_tokens TEXT")
    con.execute("UPDATE diagnostic_items SET row_tokens = search_norm")

    # ── Índices ───────────────────────────────────────────────────────────────
    con.execute("CREATE INDEX IF NOT EXISTS idx_diag_id   ON diagnostic_items(id)")
    con.execute("CREATE INDEX IF NOT EXISTS idx_diag_name ON diagnostic_items(diagnostico_presuntivo)")

    total = int(con.execute("SELECT COUNT(*) FROM diagnostic_items").fetchone()[0])
    conds = int(con.execute("SELECT COUNT(DISTINCT diagnostico_presuntivo) FROM diagnostic_items").fetchone()[0])

    # ── Catálogo DIGEMID ──────────────────────────────────────────────────────
    catalog_total = load_catalog(con, args.catalog_csv)

    # ── Metadatos de build ────────────────────────────────────────────────────
    con.execute("DROP TABLE IF EXISTS diagnostic_meta")
    con.execute("""
        CREATE TABLE diagnostic_meta AS
        SELECT
            ? AS source_csv,
            ? AS extra_csvs,
            ? AS catalog_csv,
            ?::INTEGER AS total_rows,
            ?::INTEGER AS conditions,
            ?::INTEGER AS catalog_rows,
            CURRENT_TIMESTAMP AS built_at,
            'v4-clinical-only-search_norm' AS engine_version
    """, [
        os.path.basename(args.csv),
        ','.join(os.path.basename(x) for x in (args.extra_csv or [])),
        os.path.basename(args.catalog_csv or ''),
        total, conds, catalog_total,
    ])

    con.execute("CHECKPOINT")
    con.close()

    elapsed = time.time() - t0
    print(f"✓ Base construida: {total} filas | {conds} condiciones | {catalog_total} productos DIGEMID | {elapsed:.1f}s")
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
