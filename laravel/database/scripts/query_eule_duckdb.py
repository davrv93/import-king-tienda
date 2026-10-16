#!/usr/bin/env python3
"""
query_eule_duckdb.py — Consultas de inteligencia de negocio desde DuckDB
Uso: python3 query_eule_duckdb.py --db /path/eule_business.duckdb --intent sales --company 1 --days 7
Devuelve JSON al stdout compatible con EuleController::fetchData()
"""
import sys, json, argparse
from datetime import date, timedelta

try:
    import duckdb
except ImportError:
    print(json.dumps({"ok": False, "error": "duckdb no instalado"}))
    sys.exit(1)


def fmt_date(d):
    return d.strftime("%d/%m") if d else ""


def query_sales(duck, company_id: int, days: int):
    since = (date.today() - timedelta(days=days - 1)).isoformat()
    today = date.today().isoformat()

    rows = duck.execute("""
        SELECT day::TEXT AS day, sale_count AS cnt, total
        FROM sales_daily
        WHERE company_id = ? AND day >= ?
        ORDER BY day
    """, [company_id, since]).fetchall()

    today_row = duck.execute("""
        SELECT COALESCE(SUM(sale_count),0) AS cnt, COALESCE(SUM(total),0) AS total
        FROM sales_daily
        WHERE company_id = ? AND day = ?
    """, [company_id, today]).fetchone()

    today_cnt   = int(today_row[0]) if today_row else 0
    today_total = round(float(today_row[1]) if today_row else 0, 2)

    labels = [fmt_date(date.fromisoformat(r[0])) for r in rows]
    values = [round(float(r[2]), 2) for r in rows]

    return {
        "ok":          True,
        "today_count": today_cnt,
        "today_total": today_total,
        "chart": {
            "type":   "line",
            "title":  f"Ventas últimos {days} días (S/.)",
            "color":  "#10b981",
            "labels": labels,
            "values": values,
        },
        "summary": f"Hoy: {today_cnt} ventas · S/. {today_total:,.2f}",
    }


def query_stock(duck, company_id: int, **_):
    rows = duck.execute("""
        SELECT name, stock, min_stock
        FROM stock_snapshot
        WHERE company_id = ?
          AND stock <= COALESCE(min_stock, 10)
          AND stock >= 0
          AND snapshot_at = (SELECT MAX(snapshot_at) FROM stock_snapshot WHERE company_id = ?)
        ORDER BY stock ASC
        LIMIT 12
    """, [company_id, company_id]).fetchall()

    out_of_stock = duck.execute("""
        SELECT COUNT(*) FROM stock_snapshot
        WHERE company_id = ?
          AND stock <= 0
          AND snapshot_at = (SELECT MAX(snapshot_at) FROM stock_snapshot WHERE company_id = ?)
    """, [company_id, company_id]).fetchone()
    out_cnt = int(out_of_stock[0]) if out_of_stock else 0

    labels = [r[0][:20] for r in rows]
    values = [int(r[1]) for r in rows]

    return {
        "ok":             True,
        "low_stock_count": len(rows),
        "out_of_stock":    out_cnt,
        "chart": {
            "type":   "hbar",
            "title":  "Stock actual (bajo mínimo)",
            "color":  "#f59e0b",
            "labels": labels,
            "values": values,
        } if rows else None,
        "summary": f"{len(rows)} bajo mínimo · {out_cnt} sin stock",
    }


def query_receipts(duck, company_id: int, days: int):
    since = (date.today() - timedelta(days=days - 1)).isoformat()
    today = date.today().isoformat()

    rows = duck.execute("""
        SELECT day::TEXT AS day, receipt_count AS cnt, medicines_count AS medicines
        FROM receipts_daily
        WHERE company_id = ? AND day >= ?
        ORDER BY day
    """, [company_id, since]).fetchall()

    today_cnt = duck.execute("""
        SELECT COALESCE(SUM(receipt_count),0)
        FROM receipts_daily
        WHERE company_id = ? AND day = ?
    """, [company_id, today]).fetchone()
    today_cnt = int(today_cnt[0]) if today_cnt else 0

    total_rx  = sum(int(r[1]) for r in rows)
    total_med = sum(int(r[2]) for r in rows)
    labels    = [fmt_date(date.fromisoformat(r[0])) for r in rows]
    values    = [int(r[1]) for r in rows]

    return {
        "ok":             True,
        "total_receipts": total_rx,
        "total_medicines": total_med,
        "today_count":    today_cnt,
        "chart": {
            "type":   "line",
            "title":  f"Recetas últimos {days} días",
            "color":  "#6366f1",
            "labels": labels,
            "values": values,
        },
        "summary": f"{total_rx} recetas · {total_med} medicamentos esta semana",
    }


def query_alerts(duck, company_id: int, **_):
    try:
        rows = duck.execute("""
            SELECT product_name, alert_type, lot
            FROM digemid_alerts_snap
            WHERE company_id = ? AND status = 'active'
            ORDER BY created_at DESC
            LIMIT 10
        """, [company_id]).fetchall()

        return {
            "ok":            True,
            "active_alerts": len(rows),
            "alerts":        [{"product_name": r[0], "alert_type": r[1], "lot": r[2]} for r in rows],
            "chart":         None,
            "summary":       f"{len(rows)} alertas DIGEMID activas",
        }
    except Exception:
        return {"ok": True, "active_alerts": 0, "alerts": [], "chart": None, "summary": "Sin alertas activas"}


HANDLERS = {
    "sales":    query_sales,
    "stock":    query_stock,
    "receipts": query_receipts,
    "alerts":   query_alerts,
}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--db",      default="/var/www/html/database/data/eule_business.duckdb")
    parser.add_argument("--intent",  required=True, choices=list(HANDLERS.keys()))
    parser.add_argument("--company", type=int, default=1)
    parser.add_argument("--days",    type=int, default=7)
    args = parser.parse_args()

    try:
        duck = duckdb.connect(args.db, read_only=True)
    except Exception as e:
        # DuckDB not synced yet — caller falls back to Postgres
        print(json.dumps({"ok": False, "error": f"duckdb: {e}"}))
        sys.exit(1)

    try:
        result = HANDLERS[args.intent](duck, args.company, days=args.days)
        print(json.dumps(result, ensure_ascii=False, default=str))
    except Exception as e:
        print(json.dumps({"ok": False, "error": str(e)}))
        sys.exit(1)
    finally:
        duck.close()


if __name__ == "__main__":
    main()
