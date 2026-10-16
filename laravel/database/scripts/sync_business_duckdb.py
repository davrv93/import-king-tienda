#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
sync_business_duckdb.py — Eule Business Sync
Copia datos de negocio de Postgres → DuckDB para que Gemini pueda hacer
analytics histórico (tendencias de ventas, stock, recetas, alertas).

Uso: python3 sync_business_duckdb.py --db /path/to/eule_business.duckdb
              --pg-host HOST --pg-port 5432 --pg-db DB --pg-user U --pg-pass P
              --company-id 1 --days 30

Llamado desde: php artisan eule:sync-duckdb
"""
import argparse
import json
import sys
import os
from datetime import datetime, timedelta

try:
    import duckdb
except ImportError:
    print(json.dumps({"ok": False, "error": "duckdb no instalado"}))
    sys.exit(2)

try:
    import psycopg2
    import psycopg2.extras
except ImportError:
    print(json.dumps({"ok": False, "error": "psycopg2 no instalado. Ejecutar: pip install psycopg2-binary"}))
    sys.exit(2)


def connect_postgres(host, port, dbname, user, password):
    return psycopg2.connect(
        host=host, port=port, dbname=dbname, user=user,
        password=password, connect_timeout=10,
        options="-c statement_timeout=15000"
    )


def sync(args):
    stats = {"ok": True, "synced_at": datetime.now().isoformat(), "tables": {}}
    since = (datetime.now() - timedelta(days=args.days)).strftime('%Y-%m-%d')
    company_id = args.company_id

    pg = connect_postgres(args.pg_host, args.pg_port, args.pg_db, args.pg_user, args.pg_pass)
    cur = pg.cursor(cursor_factory=psycopg2.extras.RealDictCursor)

    duck = duckdb.connect(args.db)

    # ── VENTAS por día ──────────────────────────────────────────────────────
    duck.execute("""
        CREATE TABLE IF NOT EXISTS sales_daily (
            company_id   INTEGER,
            day          DATE,
            sale_count   INTEGER,
            total        DOUBLE,
            synced_at    TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
    """)
    duck.execute("DELETE FROM sales_daily WHERE company_id = ? AND day >= ?", [company_id, since])

    try:
        cur.execute("""
            SELECT DATE(created_at) as day,
                   COUNT(*) as cnt,
                   COALESCE(SUM(total), 0) as total
            FROM sales
            WHERE company_id = %s
              AND created_at >= %s
              AND cancelled_at IS NULL
            GROUP BY DATE(created_at)
            ORDER BY day
        """, [company_id, since])
        rows = cur.fetchall()
        for r in rows:
            duck.execute(
                "INSERT INTO sales_daily (company_id, day, sale_count, total) VALUES (?,?,?,?)",
                [company_id, str(r['day']), r['cnt'], float(r['total'])]
            )
        stats["tables"]["sales_daily"] = len(rows)
    except Exception as e:
        stats["tables"]["sales_daily"] = f"error: {e}"

    # ── STOCK actual ────────────────────────────────────────────────────────
    duck.execute("""
        CREATE TABLE IF NOT EXISTS stock_snapshot (
            company_id  INTEGER,
            snapshot_at TIMESTAMP,
            product_id  INTEGER,
            name        VARCHAR,
            stock       INTEGER,
            min_stock   INTEGER,
            price       DOUBLE
        )
    """)
    duck.execute("""
        DELETE FROM stock_snapshot
        WHERE company_id = ?
          AND snapshot_at > (CURRENT_TIMESTAMP - INTERVAL '35 minutes')
    """, [company_id])

    try:
        cur.execute("""
            SELECT id, name, COALESCE(stock,0) as stock,
                   COALESCE(min_stock,10) as min_stock,
                   COALESCE(price,0) as price
            FROM products
            WHERE company_id = %s
        """, [company_id])
        rows = cur.fetchall()
        now_ts = datetime.now().isoformat()
        for r in rows:
            duck.execute(
                "INSERT INTO stock_snapshot (company_id, snapshot_at, product_id, name, stock, min_stock, price) VALUES (?,?,?,?,?,?,?)",
                [company_id, now_ts, r['id'], r['name'], int(r['stock']), int(r['min_stock']), float(r['price'])]
            )
        stats["tables"]["stock_snapshot"] = len(rows)
    except Exception as e:
        stats["tables"]["stock_snapshot"] = f"error: {e}"

    # ── RECETAS por día ─────────────────────────────────────────────────────
    duck.execute("""
        CREATE TABLE IF NOT EXISTS receipts_daily (
            company_id     INTEGER,
            day            DATE,
            receipt_count  INTEGER,
            medicines_sum  INTEGER,
            synced_at      TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
    """)
    duck.execute("DELETE FROM receipts_daily WHERE company_id = ? AND day >= ?", [company_id, since])

    try:
        cur.execute("""
            SELECT DATE(created_at) as day,
                   COUNT(*) as cnt,
                   COALESCE(SUM(medicines_count), 0) as medicines
            FROM receipts
            WHERE company_id = %s
              AND created_at >= %s
            GROUP BY DATE(created_at)
            ORDER BY day
        """, [company_id, since])
        rows = cur.fetchall()
        for r in rows:
            duck.execute(
                "INSERT INTO receipts_daily (company_id, day, receipt_count, medicines_sum) VALUES (?,?,?,?)",
                [company_id, str(r['day']), int(r['cnt']), int(r['medicines'])]
            )
        stats["tables"]["receipts_daily"] = len(rows)
    except Exception as e:
        stats["tables"]["receipts_daily"] = f"error: {e}"

    # ── ALERTAS DIGEMID activas ─────────────────────────────────────────────
    duck.execute("""
        CREATE TABLE IF NOT EXISTS digemid_alerts_snap (
            company_id   INTEGER,
            alert_id     INTEGER,
            product_name VARCHAR,
            alert_type   VARCHAR,
            lot          VARCHAR,
            status       VARCHAR,
            created_at   TIMESTAMP,
            synced_at    TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
    """)
    duck.execute("DELETE FROM digemid_alerts_snap WHERE company_id = ?", [company_id])

    try:
        cur.execute("""
            SELECT id, product_name, alert_type, lot, status, created_at
            FROM digemid_alerts
            WHERE company_id = %s
            ORDER BY created_at DESC
            LIMIT 200
        """, [company_id])
        rows = cur.fetchall()
        for r in rows:
            duck.execute(
                "INSERT INTO digemid_alerts_snap (company_id, alert_id, product_name, alert_type, lot, status, created_at) VALUES (?,?,?,?,?,?,?)",
                [company_id, r['id'], r['product_name'], r['alert_type'], r['lot'], r['status'], str(r['created_at'])]
            )
        stats["tables"]["digemid_alerts_snap"] = len(rows)
    except Exception as e:
        # Table may not exist yet
        stats["tables"]["digemid_alerts_snap"] = f"skipped: {e}"

    duck.close()
    cur.close()
    pg.close()

    print(json.dumps(stats))
    return 0


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--db',         default='/var/www/html/database/data/eule_business.duckdb')
    parser.add_argument('--pg-host',    default='postgres')
    parser.add_argument('--pg-port',    type=int, default=5432)
    parser.add_argument('--pg-db',      default='pjgfact_db')
    parser.add_argument('--pg-user',    default='pjgfact')
    parser.add_argument('--pg-pass',    default='pjgfact_secret')
    parser.add_argument('--company-id', type=int, default=1)
    parser.add_argument('--days',       type=int, default=30)
    args = parser.parse_args()
    sys.exit(sync(args))
