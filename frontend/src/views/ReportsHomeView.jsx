import React from "react";
import { navigateTo } from '../core/router.js';
import { getActiveVertical } from '../verticals/index.js';

const REPORT_CARDS = [
  {
    id: "sales",
    title: "Reporte de ventas",
    description: "Ventas generales con filtros, detalle, exportación y ticket.",
  },
  {
    id: "sales_items",
    title: "Items POS",
    description: "Detalle por línea de venta para revisar productos, lotes y totales.",
  },
  {
    id: "purchases_report",
    title: "Reporte de compras",
    description: "Órdenes y documentos de compra con detalle y exportación.",
  },
  {
    id: "sales_daily",
    title: "Ventas por día",
    description: "Resumen diario para revisar el comportamiento del periodo.",
  },
  {
    id: "expiring_products",
    requiere: "lots",
    title: "Productos por caducar",
    description: "Lotes próximos a vencer, bloqueo y control preventivo.",
  },
  {
    id: "receipts_report",
    requiere: "prescriptions",
    title: "Reporte de recetas",
    description: "Ventas con receta y acceso al comprobante asociado.",
  },
  {
    id: "inventory",
    title: "Inventario",
    description: "Stock, valorización, kardex y lotes críticos.",
  },
  {
    id: "diagnostics",
    requiere: "digemid",
    title: "Asistente semántico",
    description: "Búsqueda inteligente y apoyo operativo para el equipo.",
  },
  {
    id: "wa_pedidos",
    solo: "perfumeria",
    title: "Pedidos web",
    description: "Cada orden de la tienda web con su número, estado, pago y comprobante.",
  },
];

// Las tarjetas de salud (recetas, tamizaje, caducidad por lote) solo existen
// en el rubro que tiene esa capacidad: antes salían fijas en todos.
function tarjetasDelRubro() {
  const v = getActiveVertical();
  const caps = v.capabilities || {};
  return REPORT_CARDS.filter((c) => (!c.requiere || caps[c.requiere] !== false) && (!c.solo || c.solo === v.id));
}

// La tarjeta nombra la vista lógica; cada rubro la publica con su propia URI.
const goTo = (route) => {
  const v = getActiveVertical();
  navigateTo(v.uriFor ? v.uriFor(route) : route);
};

function ReportCard({ card }) {
  return (
    <div
      role="button"
      tabIndex={0}
      onClick={() => goTo(card.id)}
      className="panel"
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") goTo(card.id);
      }}
      style={{
        textAlign: "left",
        padding: 18,
        border: "1px solid var(--line)",
        borderRadius: 18,
        background: "var(--panel)",
        cursor: "pointer",
        boxShadow: "0 10px 30px rgba(18, 30, 60, 0.06)",
      }}
    >
      <div style={{ fontSize: 12, fontWeight: 800, color: "var(--muted)", textTransform: "uppercase", letterSpacing: "0.08em" }}>
        Reporte
      </div>
      <h3 style={{ margin: "8px 0 8px", fontSize: 20, lineHeight: 1.1 }}>
        {card.title}
      </h3>
      <p style={{ margin: 0, color: "var(--muted)", lineHeight: 1.5 }}>
        {card.description}
      </p>
      <div style={{ marginTop: 16 }}>
        <span
          style={{
            display: "inline-flex",
            alignItems: "center",
            justifyContent: "center",
            gap: 8,
            minHeight: 38,
            padding: "0 14px",
            borderRadius: 12,
            background: "var(--primary)",
            color: "#fff",
            fontWeight: 800,
          }}
        >
          Abrir reporte
        </span>
      </div>
    </div>
  );
}

function ReportsHomeView() {
  return (
    <div className="rpt-root report-root-v64" style={{ paddingBottom: 28 }}>
      <div className="report-head">
        <div>
          <h2>Reportes</h2>
          <p>
            Cada reporte abre su propia vista para evitar que una sola pantalla
            concentre demasiado estado y se deforme al navegar.
          </p>
        </div>
      <div className="report-actions">
          <button
            type="button"
            onClick={() => goTo("dashboard")}
            style={{
              minHeight: 40,
              padding: "0 14px",
              borderRadius: 12,
              border: "1px solid var(--line)",
              background: "var(--panel)",
              color: "var(--text)",
              fontWeight: 700,
            }}
          >
            Ir al dashboard
          </button>
          <button
            type="button"
            onClick={() => goTo("sales")}
            style={{
              minHeight: 40,
              padding: "0 14px",
              borderRadius: 12,
              border: "none",
              background: "var(--primary)",
              color: "#fff",
              fontWeight: 800,
            }}
          >
            Abrir ventas
          </button>
        </div>
      </div>

      <section className="panel" style={{ padding: 18, marginBottom: 18 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
          <span
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 8,
              padding: "6px 12px",
              borderRadius: 999,
              background: "rgba(6, 122, 111, 0.1)",
              color: "var(--primary)",
              fontWeight: 800,
            }}
          >
            Vistas separadas
          </span>
          <span style={{ color: "var(--muted)" }}>
            Ventas, compras, items vendidos y consultas operativas.
          </span>
        </div>
      </section>

      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))",
          gap: 16,
        }}
      >
        {tarjetasDelRubro().map((card) => (
          <ReportCard key={card.id} card={card} />
        ))}
      </div>
    </div>
  );
}

export { ReportsHomeView };
