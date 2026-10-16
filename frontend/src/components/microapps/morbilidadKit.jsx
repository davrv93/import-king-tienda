import React, { useEffect, useState } from "react";
import { CARD, num } from "./kit.jsx";
import { fetchMorbilidadEdad } from "../../services/morbilidadService.js";
import { fetchCoberturaEnfermedad } from "../../services/zona360Service.js";

// ══════════════════════════════════════════════════════════════════════════
// Kit compartido de MORBILIDAD por zona (REUNIS/HISMINSA por etapa de vida).
// Lo usan Zona 360 (tarjeta del pulso + "Ver todo") y GeoMarket (tab Salud):
// una sola implementación de la tablita y del semáforo 💊 de cobertura IA.
// ══════════════════════════════════════════════════════════════════════════

export const ETAPA_LABEL = {
  "00-11a": "0-11",
  "12-17a": "12-17",
  "18-29a": "18-29",
  "30-59a": "30-59",
  "60a >": "60+",
};
export const ETAPA_ORDEN = ["00-11a", "12-17a", "18-29a", "30-59a", "60a >"];
export const ETAPA_ICON = {
  "00-11a": "👶",
  "12-17a": "🧒",
  "18-29a": "🧑",
  "30-59a": "🧔",
  "60a >": "🧓",
};
export const COB_TONE = {
  buena: { icon: "🟢", label: "Cubierta", color: "var(--success)" },
  parcial: { icon: "🟡", label: "Parcial", color: "var(--warning)" },
  nula: { icon: "🔴", label: "Sin cobertura", color: "var(--danger)" },
};

/** Detalle COMPLETO como tablita: columnas por edad (con icono) y columna 💊
    de cobertura — el ❓ evalúa esa enfermedad contra el inventario con IA.
    Alto fijo con scroll interno (regla de la casa). */
export function MorbilidadDetalle({ data, cobertura, toast }) {
  const [q, setQ] = useState("");
  const [cobMap, setCobMap] = useState(() => {
    const m = {};
    (cobertura?.items || []).forEach((i) => {
      m[i.codigo] = i;
    });
    return m;
  });
  const [loadingCod, setLoadingCod] = useState("");
  const [openCod, setOpenCod] = useState("");

  const cats = (data?.categorias || []).filter((c) => {
    if (!q) return true;
    const t = `${c.codigo} ${c.descripcion} ${c.grupo || ""}`.toLowerCase();
    return t.includes(q.toLowerCase());
  });

  const evaluar = async (c) => {
    if (loadingCod) return;
    setLoadingCod(c.codigo);
    try {
      const r = await fetchCoberturaEnfermedad({
        codigo: c.codigo,
        descripcion: c.descripcion,
      });
      if (r?.ok && r.item) {
        setCobMap((m) => ({ ...m, [c.codigo]: r.item }));
        setOpenCod(c.codigo);
      } else {
        toast?.(r?.message || "La IA no pudo evaluar esta enfermedad", "warning");
      }
    } catch (e) {
      toast?.(e?.message || "No se pudo evaluar", "warning");
    } finally {
      setLoadingCod("");
    }
  };

  const th = {
    padding: "7px 6px",
    fontSize: 10.5,
    fontWeight: 800,
    color: "var(--muted)",
    position: "sticky",
    top: 0,
    background: "var(--panel)",
    zIndex: 1,
    borderBottom: "2px solid var(--line)",
    whiteSpace: "nowrap",
  };
  const tdNum = {
    padding: "6px 6px",
    textAlign: "right",
    fontVariantNumeric: "tabular-nums",
    fontSize: 11.3,
    whiteSpace: "nowrap",
  };

  return (
    <div>
      <p className="muted" style={{ margin: "0 0 8px", fontSize: 11 }}>
        {num(data.total)} casos · {data.n_categorias} enfermedades CIE-10 ·{" "}
        {data.anio} · {data.fuente} · 💊 = ¿tu inventario la cubre? (❓ evalúa
        con IA)
      </p>
      <input
        value={q}
        onChange={(e) => setQ(e.target.value)}
        placeholder="Buscar enfermedad, código o grupo…"
        style={{
          width: "100%",
          padding: "7px 10px",
          borderRadius: 8,
          border: "1px solid var(--line-strong)",
          fontSize: 12.5,
          background: "var(--panel)",
          marginBottom: 8,
        }}
      />
      <div
        style={{
          maxHeight: "55vh",
          overflowY: "auto",
          overflowX: "auto",
          border: "1px solid var(--line)",
          borderRadius: 10,
        }}
      >
        <table style={{ width: "100%", borderCollapse: "collapse", minWidth: 560 }}>
          <thead>
            <tr style={{ textAlign: "left" }}>
              <th style={th}>Enfermedad</th>
              {ETAPA_ORDEN.map((et) => (
                <th
                  key={et}
                  style={{ ...th, textAlign: "right" }}
                  title={ETAPA_LABEL[et] || et}
                >
                  {ETAPA_ICON[et]}{" "}
                  <span style={{ fontWeight: 700 }}>{ETAPA_LABEL[et]}</span>
                </th>
              ))}
              <th style={{ ...th, textAlign: "right" }}>Total</th>
              <th style={{ ...th, textAlign: "center" }}>💊</th>
            </tr>
          </thead>
          <tbody>
            {cats.map((c, idx) => {
              const cob = cobMap[c.codigo];
              const tone = cob ? COB_TONE[cob.cobertura] || COB_TONE.parcial : null;
              const open = openCod === c.codigo && cob;
              const zebra = idx % 2 === 1 ? "var(--panel-2)" : "transparent";
              return (
                <React.Fragment key={c.codigo}>
                  <tr
                    style={{
                      borderBottom: open ? "none" : "1px solid var(--line)",
                      background: zebra,
                    }}
                  >
                    <td style={{ padding: "6px 8px", minWidth: 170 }}>
                      <div style={{ fontSize: 11.5, fontWeight: 750 }}>
                        {c.codigo} · {c.descripcion}
                      </div>
                    </td>
                    {ETAPA_ORDEN.map((et) => (
                      <td key={et} style={tdNum} className="muted">
                        {c.etapas?.[et] ? num(c.etapas[et]) : "—"}
                      </td>
                    ))}
                    <td style={{ ...tdNum, fontWeight: 800, color: "var(--warning)" }}>
                      {num(c.casos)}
                    </td>
                    <td style={{ padding: "4px 6px", textAlign: "center" }}>
                      {cob ? (
                        <button
                          type="button"
                          title={`${tone.label} — toca para ver el detalle`}
                          onClick={() => setOpenCod(open ? "" : c.codigo)}
                          style={{
                            border: "none",
                            background: "transparent",
                            cursor: "pointer",
                            fontSize: 14,
                            lineHeight: 1,
                          }}
                        >
                          {tone.icon}
                        </button>
                      ) : (
                        <button
                          type="button"
                          title="Evaluar con IA si tu inventario cubre esta enfermedad"
                          onClick={() => evaluar(c)}
                          disabled={loadingCod !== ""}
                          style={{
                            border: "1px solid var(--line-strong)",
                            background: "var(--panel)",
                            borderRadius: 999,
                            width: 24,
                            height: 24,
                            cursor: loadingCod ? "wait" : "pointer",
                            fontSize: 11.5,
                            fontWeight: 800,
                            color: "var(--primary)",
                            lineHeight: 1,
                          }}
                        >
                          {loadingCod === c.codigo ? "…" : "❓"}
                        </button>
                      )}
                    </td>
                  </tr>
                  {open && (
                    <tr style={{ borderBottom: "1px solid var(--line)", background: zebra }}>
                      <td
                        colSpan={ETAPA_ORDEN.length + 3}
                        style={{ padding: "0 10px 9px", fontSize: 11 }}
                      >
                        <span style={{ fontWeight: 800, color: tone.color }}>
                          {tone.icon} {tone.label}
                        </span>
                        {cob.productos?.length > 0 && (
                          <span> · <b>Tienes:</b> {cob.productos.join(" · ")}</span>
                        )}
                        {cob.faltantes?.length > 0 && (
                          <span style={{ color: "var(--warning)" }}>
                            {" "}· <b>Faltaría (IA):</b> {cob.faltantes.join(" · ")}
                          </span>
                        )}
                        {!cob.productos?.length && !cob.faltantes?.length && (
                          <span className="muted"> · sin detalle</span>
                        )}
                      </td>
                    </tr>
                  )}
                </React.Fragment>
              );
            })}
            {!cats.length && (
              <tr>
                <td
                  colSpan={ETAPA_ORDEN.length + 3}
                  className="muted"
                  style={{ padding: "12px 10px", fontSize: 12 }}
                >
                  Sin resultados{q ? ` para «${q}»` : ""}.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/** Modal ligero propio del kit (mismo look que el de Zona 360). */
function MorbModal({ title, onClose, children }) {
  return (
    <div
      onClick={onClose}
      style={{
        position: "fixed",
        inset: 0,
        background: "rgba(15,23,42,0.45)",
        zIndex: 300,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: 14,
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          width: "min(680px, 96vw)",
          maxHeight: "88vh",
          overflowY: "auto",
          background: "var(--panel)",
          borderRadius: 14,
          border: "1px solid var(--line)",
          boxShadow: "0 18px 50px rgba(0,0,0,0.3)",
          padding: 16,
        }}
      >
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            gap: 8,
            marginBottom: 10,
          }}
        >
          <strong style={{ fontSize: 13.5 }}>{title}</strong>
          <button
            type="button"
            onClick={onClose}
            aria-label="Cerrar"
            style={{
              border: "none",
              background: "transparent",
              color: "var(--muted)",
              cursor: "pointer",
              fontSize: 16,
              lineHeight: 1,
            }}
          >
            ✕
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

/** Tarjeta AUTO-CONTENIDA "Enfermedades por la zona": resuelve el distrito del
    pin de GeoMarket vía /apps/morbilidad/edad, pinta las barras por edad con su
    diagnóstico top y abre el detalle completo. Para vistas fuera de Zona 360
    (p. ej. el tab Salud de GeoMarket). */
export function MorbilidadZonaCard({ toast }) {
  const [res, setRes] = useState(null);
  const [loading, setLoading] = useState(true);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    let vivo = true;
    fetchMorbilidadEdad({ limit: 200 })
      .then((r) => {
        if (vivo) setRes(r);
      })
      .catch((e) => {
        if (vivo) toast?.(e?.message || "No se pudo cargar morbilidad", "warning");
      })
      .finally(() => {
        if (vivo) setLoading(false);
      });
    return () => {
      vivo = false;
    };
  }, [toast]);

  if (loading) return <p className="muted">Cargando morbilidad de tu zona…</p>;
  if (!res?.ok) {
    return (
      <div style={{ ...CARD, textAlign: "center", padding: "22px 14px" }}>
        <div style={{ fontSize: 34 }}>🩺</div>
        <div style={{ fontSize: 14, fontWeight: 700, marginTop: 6 }}>
          {res?.needs_distrito
            ? "Define tu dirección para ver la salud de tu zona"
            : res?.message || "Sin data de morbilidad para tu distrito"}
        </div>
        <p
          className="muted"
          style={{ fontSize: 12, margin: "5px auto 0", maxWidth: 440, lineHeight: 1.55 }}
        >
          La morbilidad REUNIS/HISMINSA está cargada para los 170 distritos del
          departamento de Lima y se muestra según el pin que guardes aquí en
          GeoMarket.
        </p>
      </div>
    );
  }

  // Top-1 por etapa calculado de las categorías (vienen con desglose etario).
  const cats = res.categorias || [];
  const topDe = (et) => {
    let best = null;
    for (const c of cats) {
      const v = c.etapas?.[et] || 0;
      if (v > 0 && (!best || v > best.v)) best = { c, v };
    }
    return best;
  };

  return (
    <div style={{ ...CARD, display: "flex", flexDirection: "column", gap: 8 }}>
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          gap: 8,
          flexWrap: "wrap",
        }}
      >
        <div>
          <div style={{ fontSize: 12.5, fontWeight: 800 }}>
            🩺 Enfermedades por la zona · {res.distrito}
            {res.provincia && res.provincia !== "LIMA" && (
              <span className="muted"> ({res.provincia})</span>
            )}
          </div>
          <div className="muted" style={{ fontSize: 11, marginTop: 2 }}>
            REUNIS {res.anio} · {num(res.total)} casos · según tu pin guardado
          </div>
        </div>
        <button
          type="button"
          onClick={() => setOpen(true)}
          style={{
            border: "1px solid var(--line-strong)",
            background: "var(--panel)",
            color: "var(--primary)",
            borderRadius: 999,
            padding: "4px 12px",
            fontSize: 11,
            fontWeight: 800,
            cursor: "pointer",
          }}
        >
          Ver todo →
        </button>
      </div>

      <div style={{ display: "grid", gap: 5 }}>
        {(res.etapas || []).map((e) => {
          const top1 = topDe(e.etapa);
          return (
            <div
              key={e.etapa}
              title={top1 ? `${top1.c.codigo} ${top1.c.descripcion} — ${num(top1.v)}` : ""}
              style={{
                display: "grid",
                gridTemplateColumns: "52px 1fr auto",
                alignItems: "center",
                gap: 8,
              }}
            >
              <span style={{ fontSize: 10.8, fontWeight: 800 }}>
                {ETAPA_ICON[e.etapa]} {ETAPA_LABEL[e.etapa] || e.etapa}
              </span>
              <span
                style={{
                  position: "relative",
                  height: 16,
                  borderRadius: 6,
                  background: "var(--panel-2)",
                  border: "1px solid var(--line)",
                  overflow: "hidden",
                }}
              >
                <span
                  style={{
                    position: "absolute",
                    inset: 0,
                    width: `${Math.max(2, e.pct)}%`,
                    background: "color-mix(in srgb, var(--primary) 75%, transparent)",
                    borderRadius: 6,
                  }}
                />
                {top1 && (
                  <span
                    style={{
                      position: "absolute",
                      left: 6,
                      top: 0,
                      bottom: 0,
                      display: "flex",
                      alignItems: "center",
                      fontSize: 9.5,
                      fontWeight: 700,
                      whiteSpace: "nowrap",
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      maxWidth: "94%",
                      color: "var(--text)",
                    }}
                  >
                    {top1.c.codigo} · {top1.c.descripcion}
                  </span>
                )}
              </span>
              <span
                style={{ fontSize: 10.8, fontWeight: 800, minWidth: 74, textAlign: "right" }}
              >
                {num(e.casos)} · {e.pct}%
              </span>
            </div>
          );
        })}
      </div>

      {open && (
        <MorbModal
          title={`🩺 Morbilidad completa · ${res.distrito}`}
          onClose={() => setOpen(false)}
        >
          <MorbilidadDetalle data={res} toast={toast} />
        </MorbModal>
      )}
    </div>
  );
}
