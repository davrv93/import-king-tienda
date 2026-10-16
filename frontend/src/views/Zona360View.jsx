import React, { useCallback, useEffect, useRef, useState } from "react";
import { Button, useToast } from "../core/shared.jsx";
import {
  NotInstalled,
  CARD,
  num,
  isGate,
} from "../components/microapps/kit.jsx";
import {
  fetchPulso,
  setJugadaEstado,
  fetchCoberturaEnfermedad,
  fetchInformeData,
} from "../services/zona360Service.js";

// ── HTML imprimible del informe ejecutivo (Chrome → Guardar como PDF) ────────
const escapeHtml = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
function htmlInforme(inf) {
  const e = escapeHtml;
  const S = (v) => "S/ " + Math.round(Number(v) || 0).toLocaleString("es-PE");
  const N = (v) => Number(v || 0).toLocaleString("es-PE");
  const p = inf.posicion || {};
  const morb = inf.morbilidad || {};
  const edad = morb.edad || null;
  const fecha = new Date().toLocaleDateString("es-PE", { year: "numeric", month: "long", day: "numeric" });
  const score = inf.score?.value != null ? inf.score.value : "–";
  const parts = (inf.score?.parts || []).map((x) => `${e(x.label)} ${x.v}`).join(" · ");
  const th = (t, right) => `<th style="text-align:${right ? "right" : "left"};padding:5px 8px;border-bottom:2px solid #111">${t}</th>`;
  const fila = (cols) => `<tr>${cols.map((c, i) => `<td style="padding:5px 8px;border-bottom:1px solid #e5e7eb;${i > 0 ? "text-align:right;white-space:nowrap;" : ""}">${c}</td>`).join("")}</tr>`;
  const mapa = (b64, cap) => b64 ? `<figure style="margin:10px 0"><img src="data:image/png;base64,${b64}" style="width:100%;border:1px solid #e5e7eb;border-radius:8px"/><figcaption style="font-size:9.5px;color:#6b7280;margin-top:3px">${e(cap)} — 🔵 referencia · 🔴 boticas · 🟣 IPRESS (RENIPRESS)</figcaption></figure>` : "";
  const barra = (pct) => `<span style="display:inline-block;width:90px;height:8px;background:#e5e7eb;border-radius:4px;vertical-align:middle"><span style="display:block;height:8px;width:${Math.min(100, Math.round(pct))}%;background:#0f766e;border-radius:4px"></span></span>`;

  return `<title>Informe Zona 360 — ${e(inf.botica)}</title>
<style>
  body{font-family:-apple-system,Segoe UI,sans-serif;color:#111827;margin:0;padding:34px 40px;font-size:12px;line-height:1.55}
  h1{font-size:21px;margin:0}h2{font-size:14px;margin:22px 0 6px;color:#0f766e;border-bottom:2px solid #0f766e;padding-bottom:3px}
  h3{font-size:12px;margin:12px 0 4px}
  table{width:100%;border-collapse:collapse;font-size:11px}
  .muted{color:#6b7280}.kpi{display:inline-block;margin:0 18px 8px 0}.kpi b{font-size:17px}
  .concl{background:#f0fdf4;border-left:4px solid #0f766e;padding:10px 14px;border-radius:6px;margin:6px 0;font-size:12.5px}
  .exp{border:1px solid #e5e7eb;border-radius:10px;padding:12px 14px;margin:10px 0;page-break-inside:avoid}
  @media print{.noprint{display:none}}
</style>
<div class="noprint" style="background:#fef9c3;padding:8px 14px;border-radius:8px;margin-bottom:14px;font-size:11px">
  🖨️ Usa <b>Imprimir → Guardar como PDF</b> (Ctrl/Cmd+P). Este aviso no sale en el PDF.
</div>
<div style="display:flex;justify-content:space-between;align-items:flex-start;gap:14px">
  <div>
    <div style="font-size:10px;font-weight:700;letter-spacing:.1em;color:#0f766e">ZONA 360 · INFORME EJECUTIVO DE ESTUDIO DE MERCADO</div>
    <h1>${e(inf.botica)}</h1>
    <div class="muted">${e(inf.direccion)} · ${e(inf.distrito || "")} · ${e(fecha)}</div>
  </div>
  <div style="text-align:center;border:2px solid #0f766e;border-radius:12px;padding:8px 18px">
    <div style="font-size:26px;font-weight:800;color:#0f766e">${score}</div>
    <div style="font-size:9px;font-weight:700;color:#6b7280">SCORE DE ZONA</div>
  </div>
</div>
<div class="muted" style="font-size:10.5px;margin-top:4px">${e(parts)}</div>

<h2>1 · Tu posición en la zona</h2>
<div>
  <span class="kpi"><b>${p.recetadores_500m ?? "–"}</b> <span class="muted">recetadores ≤500 m (${p.recetadores_distrito ?? "–"} en el distrito)</span></span>
  <span class="kpi"><b>${p.rivales_1km ?? "–"}</b> <span class="muted">boticas rivales ≤1 km</span></span>
  <span class="kpi"><b>${p.denuncias_1km != null ? N(p.denuncias_1km) : "s/d"}</b> <span class="muted">denuncias PNP ≤1 km${p.denuncias_turno_top ? " · turno crítico: " + e(p.denuncias_turno_top) : ""}</span></span>
  <span class="kpi"><b>${S(p.margen_dormido)}</b> <span class="muted">margen dormido/mes (${p.margen_n} productos)</span></span>
  <span class="kpi"><b>${S(p.venta_en_riesgo)}</b> <span class="muted">venta en riesgo (${p.quiebres_n} quiebres)</span></span>
</div>
${mapa(inf.mapa_zona_b64, "Tu zona y competencia directa")}
<table>
  <tr>${th("Competencia directa")}${th("Distancia", 1)}</tr>
  ${(p.rivales_top || []).map((r) => fila([`${r.marcada ? "⭐ " : ""}${e(r.nombre)}`, `${N(r.distance)} m`])).join("")}
</table>

<h2>2 · Demanda de salud de la zona</h2>
<h3>🏥 Recetadores por tipo (RENIPRESS, distrito ${e(inf.distrito || "")})</h3>
<table>
  <tr>${th("Tipo de establecimiento")}${th("Cantidad", 1)}</tr>
  ${(inf.demanda_recetadores || []).map((c) => fila([e(c.categoria), N(c.n)])).join("")}
</table>
<h3 style="margin-top:14px">🩺 Recetadores más cercanos a tu puerta</h3>
<table>
  <tr>${th("Establecimiento")}${th("Tipo", 1)}${th("Distancia", 1)}</tr>
  ${(p.recetadores_top || []).map((r) => fila([e(r.name), e(r.category || "—"), `${N(r.distance)} m`])).join("")}
</table>
${edad ? `
<h3 style="margin-top:14px">🦠 Enfermedades top del distrito por etapa de vida <span class="muted" style="font-weight:400">(${e(edad.fuente || "REUNIS")} · ${edad.anio} · ${N(edad.total)} casos)</span></h3>
<table>
  <tr>${th("Enfermedad (CIE-10)")}${th("Casos " + edad.anio, 1)}</tr>
  ${(edad.top_categorias || []).map((c2) => fila([`<b>${e(c2.codigo)}</b> ${e(c2.descripcion)}`, N(c2.casos)])).join("")}
</table>
<h3 style="margin-top:12px">Etapas de vida: dónde está la demanda</h3>
<table>
  <tr>${th("Etapa")}${th("Casos", 1)}${th("% del distrito", 1)}${th("Top de la etapa", 1)}</tr>
  ${(edad.etapas || []).map((et) => fila([`<b>${e(et.etapa)}</b> ${barra(et.pct)}`, N(et.casos), `${et.pct}%`, e((et.top || []).slice(0, 2).map((x) => x.descripcion).join(" · ").slice(0, 60))])).join("")}
</table>` : `<p class="muted">Sin data de morbilidad por edades para este distrito — impórtala en Zona 360 → módulo de morbilidad.</p>`}
${(morb.top || []).length ? `
<h3 style="margin-top:12px">📈 Atenciones mensuales del distrito (top)</h3>
<table>
  <tr>${th("Enfermedad")}${th("Atenciones", 1)}</tr>
  ${morb.top.slice(0, 6).map((m2) => fila([`<b>${e(m2.codigo || "")}</b> ${e(m2.descripcion || "")}`, N(m2.atenciones)])).join("")}
</table>` : ""}

<h2 style="page-break-before:always">3 · Economía de tu surtido</h2>
<h3>💰 Margen dormido (top — estás por debajo de la mediana de tu zona)</h3>
<table>
  <tr>${th("Producto")}${th("Tu precio vs zona", 1)}${th("Valor/mes", 1)}</tr>
  ${(p.margen_top || []).map((m2) => fila([e(m2.name), `S/ ${Number(m2.price).toFixed(2)} vs S/ ${Number(m2.mediana).toFixed(2)}`, "+" + S(m2.monto_mes)])).join("")}
</table>
<h3 style="margin-top:12px">⚠️ Quiebres próximos (venta en riesgo)</h3>
<table>
  <tr>${th("Producto")}${th("Cobertura", 1)}${th("Pedido sugerido", 1)}${th("En juego", 1)}</tr>
  ${(p.quiebres_top || []).map((q) => fila([e(q.name), `${N(q.cobertura_dias)} días`, `${N(q.pedido_sugerido)} u.`, S(q.monto)])).join("")}
</table>
${(inf.escasez?.items || []).length ? `
<h3 style="margin-top:12px">💎 Escasez aprovechable en ${e(inf.escasez.ambito || "tu zona")} (tú lo tienes, casi nadie más)</h3>
<table>
  <tr>${th("Producto")}${th("Tu stock", 1)}${th("Boticas que lo reportan", 1)}</tr>
  ${inf.escasez.items.map((e2) => fila([e(e2.name), N(e2.stock), N(e2.n_boticas)])).join("")}
</table>` : ""}

<h2>4 · Expansión: distritos vecinos con demanda desatendida</h2>
<p class="muted" style="font-size:10.5px">Métrica clave: <b>recetadores por botica</b> = IPRESS activas (RENIPRESS) ÷ boticas geocodificadas (DIGEMID). Ratio alto = demanda clínica con poca farmacia cerca. Fuentes 100% oficiales.</p>
${(inf.expansion || []).map((x, i) => `
  <div class="exp">
    <div style="display:flex;justify-content:space-between;align-items:baseline">
      <b style="font-size:13px">${i + 1}. ${e(x.distrito)} <span class="muted" style="font-weight:400">(${e(x.provincia)})</span></b>
      <span style="font-size:15px;font-weight:800;color:#0f766e">${x.ratio_recetadores_por_botica} recetadores/botica</span>
    </div>
    <div class="muted" style="font-size:10.5px;margin-top:2px">
      ${x.ipress_activas} IPRESS activas · ${x.boticas_geo} boticas geocodificadas${x.denuncias != null ? " · " + N(x.denuncias) + " denuncias PNP" : ""}
    </div>
    ${mapa(x.mapa_b64, "Zona sugerida de " + x.distrito)}
  </div>`).join("")}
${!(inf.expansion || []).length ? '<p class="muted">Sin candidatos con datos suficientes en la provincia (se exigen ≥5 IPRESS activas por distrito).</p>' : ""}

<h2 style="page-break-before:always">5 · Conclusiones y plan de acción ${inf.conclusiones?.ia ? "<span style='font-size:10px;color:#6b7280;font-weight:400'>(IA sobre datos calculados)</span>" : ""}</h2>
${(inf.conclusiones?.items || []).map((c) => `<div class="concl">${e(c)}</div>`).join("")}

<p class="muted" style="font-size:9px;margin-top:22px;border-top:1px solid #e5e7eb;padding-top:8px">
  Generado por Zona 360 · JMD Salud — Fuentes: registro RENIPRESS (SUSALUD) georreferenciado con Google Geocoding, Observatorio de Precios DIGEMID, morbilidad REUNIS-HISMINSA (MINSA), denuncias PNP (Mapa del Delito), ventas propias (POS). ${inf.conclusiones?.ia ? "Conclusiones redactadas por IA (Gemini) exclusivamente sobre las cifras calculadas — sin datos inventados." : "Conclusiones generadas por reglas sobre las cifras calculadas."}
</p>
<script>window.onload = () => setTimeout(() => window.print(), 500);</script>`;
}
import { fetchMapObjectUrl } from "../services/geoMarketGoogleService.js";
import { fetchMorbilidadEdad } from "../services/morbilidadService.js";
import {
  MorbilidadDetalle,
  ETAPA_LABEL,
  COB_TONE,
} from "../components/microapps/morbilidadKit.jsx";

// ══════════════════════════════════════════════════════════════════════════
// Zona 360 — la portada es UNA pantalla: score + 4 tiles + feed de jugadas.
// Regla 1 del producto: nada contemplable — los gráficos viven en el modal de
// evidencia de cada jugada, nunca sueltos. Regla 3: cada jugada aceptada
// alimenta el "recibo" (ROI del mes, medido luego contra el POS).
// ══════════════════════════════════════════════════════════════════════════

const SEV_TONE = {
  good: "var(--success)",
  warning: "var(--warning)",
  serious: "#ec835a",
  critical: "var(--danger)",
  setup: "var(--info)",
};
const soles = (v) => "S/ " + num(Math.round(Number(v) || 0));


function buildAnalyticRecommendation(d, t, pendientes, aceptadas) {
  const firstPending = pendientes?.[0];
  const stockQuiebres = Math.max(0, Number(t.venta_en_riesgo_n) || 0);
  const recetadores = Math.max(0, Number(t.recetadores_500m) || 0);
  const rivales = Math.max(0, Number(t.rivales_1km) || 0);
  const security = (d.score?.parts || []).find((p) => p.label === "Seguridad");
  const summary = firstPending
    ? `Prioriza ${firstPending.titulo.toLowerCase()} porque combina stock, precio y entorno.`
    : "Tu zona se ve estable; conserva la cobertura y revisa precios y competencia con frecuencia.";
  const rules = [
    {
      label: "Stock",
      value:
        stockQuiebres > 0
          ? `${num(stockQuiebres)} quiebres`
          : "sin quiebres visibles",
    },
    {
      label: "Competencia",
      value:
        rivales > 0 ? `${num(rivales)} rivales a 1 km` : "competencia ligera",
    },
    {
      label: "Centros salud",
      value:
        recetadores > 0
          ? `${num(recetadores)} recetadores cerca`
          : "sin recetadores cerca",
    },
    {
      label: "Precio",
      value: t.tiene_match_digemid
        ? "DIGEMID activo"
        : t.tiene_import_digemid
          ? "importado · falta emparejar"
          : "sin DIGEMID",
    },
    {
      label: "Seguridad",
      value: security ? `${security.v}/100` : "sin alerta",
    },
  ];
  return { summary, rules, acceptedCount: aceptadas?.length || 0 };
}

// Mapa vía el PROXY autenticado de GeoMarket (Static Maps): la key de Google
// vive SOLO en el backend — el navegador nunca la ve (regla de la casa). Pinta
// tu botica (B, azul), rivales (rojo) y salud (verde) de la zona. DINÁMICO:
// arrastra para moverte; rueda, doble clic o botones para acercar/alejar. Cada
// variante zoom+desplazamiento se cachea y se prefetchean las vecinas, así el
// paneo se siente fluido aunque por detrás sean imágenes estáticas.
const MAP_PAN_STEP = 0.004; // ≈ 400 m por paso
const MAP_LIMITS = { zMin: 13, zMax: 18, d: 0.02 }; // mismos clamps del backend

const clampMapView = (v) => ({
  zoom: Math.max(MAP_LIMITS.zMin, Math.min(MAP_LIMITS.zMax, Math.round(v.zoom))),
  dlat: Math.max(-MAP_LIMITS.d, Math.min(MAP_LIMITS.d, v.dlat)),
  dlng: Math.max(-MAP_LIMITS.d, Math.min(MAP_LIMITS.d, v.dlng)),
});

function Zona360Map({ geography }) {
  const [view, setView] = useState({ zoom: 15, dlat: 0, dlng: 0 });
  const [url, setUrl] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [dragOffset, setDragOffset] = useState(null);
  const cacheRef = useRef(new Map());
  const dragRef = useRef(null);
  const imgElRef = useRef(null);
  const wrapRef = useRef(null);
  const wheelAccRef = useRef(0);
  const viewRef = useRef(view);
  viewRef.current = view;

  const mapKey = (v) => `${v.zoom}|${v.dlat.toFixed(4)}|${v.dlng.toFixed(4)}`;

  const fetchIntoCache = useCallback(async (v) => {
    const k = mapKey(v);
    const cache = cacheRef.current;
    if (cache.has(k)) return cache.get(k);
    const u = await fetchMapObjectUrl({ ...v, rnp: true });
    if (cache.size > 60) {
      const first = cache.keys().next().value;
      URL.revokeObjectURL(cache.get(first));
      cache.delete(first);
    }
    cache.set(k, u);
    return u;
  }, []);

  // Prefetch de variantes vecinas: el siguiente paneo/zoom sale del cache.
  const prefetchNeighbors = useCallback(
    (v) => {
      const around = [
        clampMapView({ ...v, dlat: v.dlat + MAP_PAN_STEP }),
        clampMapView({ ...v, dlat: v.dlat - MAP_PAN_STEP }),
        clampMapView({ ...v, dlng: v.dlng + MAP_PAN_STEP }),
        clampMapView({ ...v, dlng: v.dlng - MAP_PAN_STEP }),
        clampMapView({ ...v, zoom: v.zoom + 1 }),
        clampMapView({ ...v, zoom: v.zoom - 1 }),
      ];
      setTimeout(() => {
        around.forEach((n) => fetchIntoCache(n).catch(() => {}));
      }, 350);
    },
    [fetchIntoCache],
  );

  const loadMap = useCallback(
    async (v) => {
      const cached = cacheRef.current.get(mapKey(v));
      if (cached) {
        setUrl(cached);
        prefetchNeighbors(v);
        return;
      }
      setBusy(true);
      try {
        setUrl(await fetchIntoCache(v));
        setError("");
        prefetchNeighbors(v);
      } catch (e) {
        setError(e.message || "No se pudo cargar el mapa");
      } finally {
        setBusy(false);
      }
    },
    [fetchIntoCache, prefetchNeighbors],
  );

  // Si cambia la ubicación de la botica hay que vaciar el cache: la clave de
  // variante no incluye el centro y seguiría mostrando el punto anterior.
  const centerKey = `${geography?.center?.lat}|${geography?.center?.lng}`;
  const prevCenterRef = useRef(centerKey);
  useEffect(() => {
    if (!geography?.center) return;
    if (prevCenterRef.current !== centerKey) {
      prevCenterRef.current = centerKey;
      cacheRef.current.forEach((u) => {
        try {
          URL.revokeObjectURL(u);
        } catch {
          /* noop */
        }
      });
      cacheRef.current.clear();
    }
    loadMap(view);
  }, [centerKey, geography, view, loadMap]);

  // Al desmontar se liberan los blobs del cache (si no, quedan vivos en RAM).
  useEffect(() => {
    const cache = cacheRef.current;
    return () => {
      cache.forEach((u) => {
        try {
          URL.revokeObjectURL(u);
        } catch {
          /* noop */
        }
      });
      cache.clear();
    };
  }, []);

  const moveView = useCallback((p) => {
    setView((v) =>
      p.reset
        ? { zoom: 15, dlat: 0, dlng: 0 }
        : clampMapView({
            zoom: v.zoom + (p.dzoom || 0),
            dlat: v.dlat + (p.dlat || 0),
            dlng: v.dlng + (p.dlng || 0),
          }),
    );
  }, []);

  // Rueda del mouse = zoom. Listener manual con passive:false porque React
  // registra onWheel pasivo y preventDefault() no frenaría el scroll de la página.
  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const onWheel = (e) => {
      e.preventDefault();
      wheelAccRef.current += e.deltaY;
      if (Math.abs(wheelAccRef.current) < 40) return;
      const dir = wheelAccRef.current > 0 ? -1 : 1;
      wheelAccRef.current = 0;
      moveView({ dzoom: dir });
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [moveView]);

  // Arrastre: la imagen se traslada en vivo y al soltar se recentra
  // (px arrastrados → Δlat/Δlng según zoom y latitud, como en GeoMarket).
  const onMapDown = (e) => {
    if (!url) return;
    const el = imgElRef.current;
    if (!el) return;
    try {
      el.setPointerCapture?.(e.pointerId);
    } catch {
      /* noop */
    }
    dragRef.current = { x0: e.clientX, y0: e.clientY, w: el.clientWidth, moved: false };
    setDragOffset({ x: 0, y: 0 });
  };
  const onMapMove = (e) => {
    if (!dragRef.current) return;
    const dx = e.clientX - dragRef.current.x0;
    const dy = e.clientY - dragRef.current.y0;
    if (Math.abs(dx) + Math.abs(dy) > 3) dragRef.current.moved = true;
    setDragOffset({ x: dx, y: dy });
  };
  const onMapUp = (e) => {
    const dr = dragRef.current;
    dragRef.current = null;
    setDragOffset(null);
    if (!dr || !dr.moved) return;
    const dx = e.clientX - dr.x0;
    const dy = e.clientY - dr.y0;
    const lat = (geography?.center?.lat || 0) + viewRef.current.dlat;
    const cosL = Math.max(0.1, Math.cos((lat * Math.PI) / 180));
    // 640 = ancho lógico del static map; cobertura en metros / ancho CSS real.
    const mPerPx =
      ((156543.03392 * cosL) / Math.pow(2, viewRef.current.zoom) * 640) / (dr.w || 1);
    const dLng = -(dx * mPerPx) / (111320 * cosL);
    const dLat = (dy * mPerPx) / 110540;
    moveView({ dlat: dLat, dlng: dLng });
  };

  if (!geography?.center) return null;
  const riskTone =
    geography.risk?.level === "critical"
      ? "#dc2626"
      : geography.risk?.level === "serious"
        ? "#f59e0b"
        : "var(--muted)";
  const mapBtn = {
    width: 30,
    height: 30,
    borderRadius: 8,
    border: "1px solid var(--line-strong)",
    background: "var(--panel)",
    color: "var(--text)",
    fontSize: 15,
    fontWeight: 800,
    cursor: "pointer",
    boxShadow: "0 2px 8px rgba(0,0,0,0.18)",
    lineHeight: 1,
  };
  const offCenter = view.zoom !== 15 || view.dlat !== 0 || view.dlng !== 0;

  return (
    <div style={{ position: "relative", marginTop: 12 }}>
      <div style={{ ...CARD, padding: 0, overflow: "hidden" }}>
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            padding: "10px 12px",
            borderBottom: "1px solid var(--line)",
            gap: 8,
            flexWrap: "wrap",
          }}
        >
          <strong style={{ fontSize: 13 }}>🗺️ Mapa de zona</strong>
          <span style={{ display: "flex", alignItems: "center", gap: 10 }}>
            {geography.risk?.total_1km > 0 && (
              <span
                style={{ fontSize: 10.5, fontWeight: 750, color: riskTone }}
              >
                🛡️ {num(geography.risk.total_1km)} denuncias PNP · 1 km
              </span>
            )}
            <a
              href={`https://www.google.com/maps/search/?api=1&query=${geography.center.lat},${geography.center.lng}`}
              target="_blank"
              rel="noreferrer"
              style={{
                fontSize: 11.5,
                color: "var(--primary)",
                fontWeight: 700,
              }}
            >
              Abrir en Google Maps ↗
            </a>
          </span>
        </div>
        <div
          ref={wrapRef}
          style={{
            width: "100%",
            height: 280,
            background: "var(--panel-2)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            position: "relative",
            overflow: "hidden",
          }}
        >
          {url ? (
            <img
              ref={imgElRef}
              src={url}
              alt="Mapa de tu zona: botica, rivales y salud (arrastra para moverte)"
              draggable={false}
              onPointerDown={onMapDown}
              onPointerMove={onMapMove}
              onPointerUp={onMapUp}
              onPointerCancel={onMapUp}
              onDoubleClick={() => moveView({ dzoom: 1 })}
              style={{
                width: "100%",
                height: "100%",
                objectFit: "cover",
                opacity: busy ? 0.55 : 1,
                transition: dragOffset ? "none" : "opacity .2s",
                cursor: dragOffset ? "grabbing" : "grab",
                touchAction: "none",
                userSelect: "none",
                transform: dragOffset
                  ? `translate(${dragOffset.x}px, ${dragOffset.y}px)`
                  : "none",
              }}
            />
          ) : (
            <span className="muted" style={{ fontSize: 11.5 }}>
              {error || "Cargando mapa…"}
            </span>
          )}
          {url && (
            <>
              <div
                style={{
                  position: "absolute",
                  right: 10,
                  top: 10,
                  display: "flex",
                  flexDirection: "column",
                  gap: 6,
                }}
              >
                <button
                  type="button"
                  style={mapBtn}
                  title="Acercar (o doble clic / rueda)"
                  onClick={() => moveView({ dzoom: 1 })}
                >
                  ＋
                </button>
                <button
                  type="button"
                  style={mapBtn}
                  title="Alejar"
                  onClick={() => moveView({ dzoom: -1 })}
                >
                  －
                </button>
                {offCenter && (
                  <button
                    type="button"
                    style={{ ...mapBtn, fontSize: 12 }}
                    title="Volver a tu botica"
                    onClick={() => moveView({ reset: true })}
                  >
                    ⌂
                  </button>
                )}
              </div>
              <span
                style={{
                  position: "absolute",
                  right: 10,
                  bottom: 10,
                  fontSize: 10,
                  fontWeight: 800,
                  color: "var(--muted)",
                  background: "var(--panel)",
                  border: "1px solid var(--line)",
                  borderRadius: 6,
                  padding: "2px 7px",
                }}
              >
                z{view.zoom} · arrastra el mapa
              </span>
            </>
          )}
        </div>
      </div>
      <div
        style={{
          position: "absolute",
          left: 12,
          bottom: 12,
          display: "flex",
          flexWrap: "wrap",
          gap: 6,
          background: "rgba(255,255,255,0.92)",
          border: "1px solid var(--line)",
          borderRadius: 999,
          padding: "6px 10px",
          boxShadow: "0 6px 18px rgba(0,0,0,0.12)",
        }}
      >
        <span
          style={{
            fontSize: 10.8,
            fontWeight: 700,
            display: "flex",
            alignItems: "center",
            gap: 5,
            color: "#111",
          }}
        >
          <span
            style={{
              width: 10,
              height: 10,
              borderRadius: "50%",
              background: "#2563eb",
            }}
          />{" "}
          Tu botica
        </span>
        <span
          style={{
            fontSize: 10.8,
            fontWeight: 700,
            display: "flex",
            alignItems: "center",
            gap: 5,
            color: "#111",
          }}
        >
          <span
            style={{
              width: 10,
              height: 10,
              borderRadius: "50%",
              background: "#dc2626",
            }}
          />{" "}
          Rivales
        </span>
        <span
          style={{
            fontSize: 10.8,
            fontWeight: 700,
            display: "flex",
            alignItems: "center",
            gap: 5,
            color: "#111",
          }}
        >
          <span
            style={{
              width: 10,
              height: 10,
              borderRadius: "50%",
              background: "#16a34a",
            }}
          />{" "}
          Salud
        </span>
        <span
          style={{
            fontSize: 10.8,
            fontWeight: 700,
            display: "flex",
            alignItems: "center",
            gap: 5,
            color: "#111",
          }}
        >
          <span
            style={{
              width: 10,
              height: 10,
              borderRadius: "50%",
              background: "#7c3aed",
            }}
          />{" "}
          IPRESS (RENIPRESS)
        </span>
      </div>
    </div>
  );
}

// ── Gauge SVG del score (arco dinámico) ──────────────────────────────────────
function ScoreGauge({ value }) {
  const v = Math.max(0, Math.min(100, Number(value) || 0));
  const a = Math.PI * (v / 100);
  const x = 75 - 63 * Math.cos(a);
  const y = 84 - 63 * Math.sin(a);
  return (
    <svg
      width="132"
      height="82"
      viewBox="0 0 150 92"
      role="img"
      aria-label={`Score de zona: ${v} de 100`}
    >
      <path
        d="M 12 84 A 63 63 0 0 1 138 84"
        fill="none"
        stroke="var(--line)"
        strokeWidth="13"
        strokeLinecap="round"
      />
      {v > 0 && (
        <path
          d={`M 12 84 A 63 63 0 0 1 ${x.toFixed(1)} ${y.toFixed(1)}`}
          fill="none"
          stroke="var(--primary)"
          strokeWidth="13"
          strokeLinecap="round"
        />
      )}
      <text
        x="75"
        y="70"
        textAnchor="middle"
        fontSize="27"
        fontWeight="850"
        fill="var(--text)"
      >
        {value == null ? "–" : v}
      </text>
      <text
        x="75"
        y="84"
        textAnchor="middle"
        fontSize="9.5"
        fontWeight="700"
        fill="var(--muted)"
      >
        SCORE DE ZONA
      </text>
    </svg>
  );
}

// ── Modal de evidencia (overlay ligero, cierra con fondo o ✕) ────────────────
function Modal({ title, onClose, children }) {
  useEffect(() => {
    const esc = (e) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [onClose]);
  return (
    <div
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label={title}
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 1000,
        background: "rgba(8,18,15,.55)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: 16,
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          background: "var(--panel)",
          border: "1px solid var(--line-strong)",
          borderRadius: 16,
          width: "min(680px, 96vw)",
          maxHeight: "86vh",
          display: "flex",
          flexDirection: "column",
        }}
      >
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            gap: 10,
            padding: "12px 16px",
            borderBottom: "1px solid var(--line)",
          }}
        >
          <strong style={{ fontSize: 14 }}>{title}</strong>
          <button
            onClick={onClose}
            aria-label="Cerrar"
            style={{
              border: "none",
              background: "var(--panel-2)",
              color: "var(--text)",
              width: 28,
              height: 28,
              borderRadius: 8,
              fontWeight: 700,
              cursor: "pointer",
            }}
          >
            ✕
          </button>
        </div>
        <div style={{ padding: 16, overflow: "auto" }}>{children}</div>
      </div>
    </div>
  );
}

// ── Evidencias por tipo ──────────────────────────────────────────────────────

/** Tabla de posiciones de precios: quién vende a cuánto, tú resaltado. */
function EvidPrecios({ ev }) {
  const p = ev.producto || {};
  const tabla = ev.tabla || [];
  const rows = [
    ...tabla.map((t) => ({ ...t, tu: false })),
    { botica: "TÚ", distrito: "", precio: p.price, tu: true },
  ]
    .filter((r) => r.precio != null)
    .sort((a, b) => a.precio - b.precio);
  const max = Math.max(1, ...rows.map((r) => r.precio));
  const masCaras = tabla.filter((t) => t.precio > p.price).length;
  let medianaPintada = false;
  return (
    <div>
      <p style={{ margin: "0 0 4px", fontSize: 13, fontWeight: 750 }}>
        {masCaras} de {tabla.length} boticas venden más caro que tú · mediana{" "}
        {soles(p.mediana)}
      </p>
      <p className="muted" style={{ margin: "0 0 10px", fontSize: 11 }}>
        {p.name} · {p.n_boticas} boticas de <b>{p.ambito_label || "tu zona"}</b>{" "}
        (Observatorio DIGEMID) · precios <b>por unidad</b> (match{" "}
        {p.match || "alta"}
        {p.fuente_unidad === "unidad"
          ? " · tu precio: modo unidad"
          : p.fuente_unidad === "modo"
            ? " · tu precio: derivado de tu presentación"
            : p.fuente_unidad === "texto"
              ? " · tu precio: derivado del texto de presentación"
              : ""}
        )
      </p>
      {rows.map((r, i) => {
        const divisor =
          !medianaPintada && r.precio >= p.mediana && (medianaPintada = true);
        return (
          <React.Fragment key={i}>
            {divisor && (
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 8,
                  margin: "9px 0 2px",
                  fontSize: 10,
                  fontWeight: 750,
                  color: "var(--muted)",
                }}
              >
                <span
                  style={{
                    flex: 1,
                    borderTop: "2px dashed var(--line-strong)",
                  }}
                />
                mediana {soles(p.mediana)}
                <span
                  style={{
                    flex: 1,
                    borderTop: "2px dashed var(--line-strong)",
                  }}
                />
              </div>
            )}
            <div
              style={{
                display: "grid",
                gridTemplateColumns: "150px 1fr 60px",
                gap: 10,
                alignItems: "center",
                fontSize: 11.5,
                marginTop: 7,
                ...(r.tu
                  ? {
                      background:
                        "color-mix(in srgb, var(--primary) 10%, var(--panel))",
                      borderRadius: 9,
                      padding: "5px 6px",
                      fontWeight: 750,
                    }
                  : {}),
              }}
            >
              <span style={{ lineHeight: 1.25 }}>
                {r.tu ? "TÚ · tu botica" : r.botica}
                {r.distrito ? (
                  <span
                    className="muted"
                    style={{ display: "block", fontSize: 9.5 }}
                  >
                    {r.distrito}
                  </span>
                ) : null}
              </span>
              <span
                style={{
                  height: 13,
                  background: "var(--panel-2)",
                  borderRadius: 7,
                  overflow: "hidden",
                }}
              >
                <span
                  style={{
                    display: "block",
                    height: "100%",
                    width: `${Math.round((r.precio / max) * 100)}%`,
                    borderRadius: 7,
                    background: r.tu ? "var(--primary)" : "var(--line-strong)",
                  }}
                />
              </span>
              <span
                style={{
                  fontWeight: 750,
                  textAlign: "right",
                  fontVariantNumeric: "tabular-nums",
                }}
              >
                S/ {Number(r.precio).toFixed(2)}
              </span>
            </div>
          </React.Fragment>
        );
      })}
      {p.unidades_mes > 0 && (
        <p className="muted" style={{ fontSize: 11, margin: "10px 0 0" }}>
          Vendes ~{num(p.unidades_mes)} unid./mes: cerrar la brecha vale{" "}
          <b>{soles(p.monto_mes)}/mes</b>.
        </p>
      )}
    </div>
  );
}

/** Stock: cobertura, pedido sugerido y los recetadores con nombre. */
function EvidStock({ ev }) {
  const q = ev.producto || {};
  const recs = ev.recetadores || [];
  return (
    <div>
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit, minmax(120px, 1fr))",
          gap: 1,
          background: "var(--line)",
          border: "1px solid var(--line)",
          borderRadius: 12,
          overflow: "hidden",
          marginBottom: 12,
        }}
      >
        {[
          {
            l: "Cobertura",
            v: `${num(q.cobertura_dias)} días`,
            tone: "var(--danger)",
          },
          { l: "Venta diaria", v: soles(q.venta_dia) },
          { l: "Stock actual", v: num(q.stock) },
          {
            l: "Pedido sugerido",
            v: `${num(q.pedido_sugerido)} unid.`,
            tone: "var(--primary)",
          },
        ].map((t) => (
          <div
            key={t.l}
            style={{ background: "var(--panel)", padding: "9px 11px" }}
          >
            <div
              style={{
                fontSize: 9.5,
                fontWeight: 750,
                textTransform: "uppercase",
                color: "var(--muted)",
              }}
            >
              {t.l}
            </div>
            <div
              style={{
                fontSize: 17,
                fontWeight: 850,
                color: t.tone || "var(--text)",
              }}
            >
              {t.v}
            </div>
          </div>
        ))}
      </div>
      <p className="muted" style={{ fontSize: 11, margin: "0 0 10px" }}>
        Pedido sugerido = demanda prevista ({num(q.unidades_dia)}/día × 21 días)
        − stock actual. Un número listo para el proveedor.
      </p>
      {recs.length > 0 && (
        <div>
          <div style={{ fontSize: 12, fontWeight: 750, marginBottom: 6 }}>
            ¿Quiénes recetan cerca? — con nombre (RENIPRESS)
          </div>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
            {recs.map((r, i) => (
              <span
                key={i}
                style={{
                  fontSize: 10.5,
                  border: "1px solid var(--line)",
                  borderRadius: 8,
                  padding: "3px 9px",
                }}
              >
                <b>{r.name}</b>{" "}
                <span className="muted">· {num(r.distance)} m</span>
              </span>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

/** Horario: ventas por franja vs turnos con denuncias. */
function EvidHorario({ ev }) {
  const franjas = ev.franjas || {};
  const turnos = ev.por_turno || {};
  const maxRev = Math.max(1, ...Object.values(franjas).map((f) => f.rev));
  const maxTurno = Math.max(1, ...Object.values(turnos));
  return (
    <div>
      <div style={{ fontSize: 12, fontWeight: 750, marginBottom: 4 }}>
        Tu venta por hora (90 días)
      </div>
      <div
        style={{ display: "flex", alignItems: "flex-end", gap: 2, height: 64 }}
      >
        {Array.from({ length: 24 }, (_, h) => {
          const rev = franjas[h]?.rev || 0;
          const nocturna = h >= 21 && h <= 23;
          return (
            <div
              key={h}
              title={`${h}:00 · ${soles(rev)}`}
              style={{
                flex: 1,
                height: `${Math.max(3, Math.round((rev / maxRev) * 100))}%`,
                borderRadius: 3,
                background: nocturna ? "var(--danger)" : "var(--primary)",
                opacity: rev > 0 ? 1 : 0.25,
              }}
            />
          );
        })}
      </div>
      <div
        className="muted"
        style={{
          display: "flex",
          justifyContent: "space-between",
          fontSize: 9.5,
          marginTop: 2,
        }}
      >
        <span>0 h</span>
        <span>6 h</span>
        <span>12 h</span>
        <span>18 h</span>
        <span style={{ color: "var(--danger)", fontWeight: 700 }}>21–23 h</span>
      </div>
      <div style={{ fontSize: 12, fontWeight: 750, margin: "14px 0 4px" }}>
        Denuncias PNP de tu km² por turno
      </div>
      {Object.entries(turnos).map(([t, v]) => (
        <div
          key={t}
          style={{
            display: "grid",
            gridTemplateColumns: "110px 1fr 40px",
            gap: 8,
            alignItems: "center",
            fontSize: 11.5,
            marginTop: 4,
          }}
        >
          <span style={{ textTransform: "capitalize" }}>{t.toLowerCase()}</span>
          <span
            style={{
              height: 8,
              background: "var(--panel-2)",
              borderRadius: 4,
              overflow: "hidden",
            }}
          >
            <span
              style={{
                display: "block",
                height: "100%",
                width: `${Math.round((v / maxTurno) * 100)}%`,
                background: "var(--danger)",
                borderRadius: 4,
              }}
            />
          </span>
          <span style={{ fontWeight: 750, textAlign: "right" }}>{num(v)}</span>
        </div>
      ))}
      {ev.noche && (
        <p className="muted" style={{ fontSize: 11, margin: "10px 0 0" }}>
          La franja 21–23 h aporta {ev.noche.share_pct}% de tu venta (
          {soles(ev.noche.rev_dia)}/noche). Mantener la venta por delivery
          reduce exposición sin regalarla.
        </p>
      )}
    </div>
  );
}

/** Morbilidad del distrito × cobertura del inventario (semáforo por enfermedad). */

function EvidMorbilidad({ ev }) {
  const items = ev.cobertura?.items || [];
  return (
    <div>
      <p style={{ margin: "0 0 4px", fontSize: 13, fontWeight: 750 }}>
        {ev.cobertura?.sin_cobertura || 0} enfermedades top sin respuesta en tu
        inventario · {ev.cobertura?.parciales || 0} con cobertura parcial
      </p>
      <p className="muted" style={{ margin: "0 0 10px", fontSize: 11 }}>
        Morbilidad {ev.anio || ""} de {ev.distrito || "tu distrito"}{" "}
        (REUNIS/HISMINSA) cruzada con tus {ev.cobertura?.inventario_evaluado}{" "}
        productos con stock · {ev.cobertura?.generado_por}
      </p>
      <div style={{ display: "grid", gap: 7, maxHeight: 320, overflowY: "auto" }}>
        {items.map((it) => {
          const tone = COB_TONE[it.cobertura] || COB_TONE.parcial;
          return (
            <div
              key={it.codigo}
              style={{
                border: "1px solid var(--line)",
                borderRadius: 10,
                padding: "8px 10px",
                background: "var(--panel-2)",
              }}
            >
              <div
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  gap: 8,
                  alignItems: "baseline",
                }}
              >
                <span style={{ fontSize: 11.8, fontWeight: 750 }}>
                  {it.codigo} · {it.descripcion}
                </span>
                <span
                  style={{
                    fontSize: 10.5,
                    fontWeight: 800,
                    color: tone.color,
                    whiteSpace: "nowrap",
                  }}
                >
                  {tone.icon} {tone.label}
                </span>
              </div>
              <div className="muted" style={{ fontSize: 10.5, marginTop: 2 }}>
                {num(it.casos)} casos en el distrito
              </div>
              {it.productos?.length > 0 && (
                <div style={{ fontSize: 10.8, marginTop: 4 }}>
                  <b>Tienes:</b> {it.productos.join(" · ")}
                </div>
              )}
              {it.faltantes?.length > 0 && (
                <div
                  style={{ fontSize: 10.8, marginTop: 2, color: "var(--warning)" }}
                >
                  <b>Faltaría (sugerencia IA):</b> {it.faltantes.join(" · ")}
                </div>
              )}
            </div>
          );
        })}
      </div>
      {ev.etapas?.length > 0 && (
        <p className="muted" style={{ margin: "10px 0 0", fontSize: 10.5 }}>
          Perfil de edad del distrito:{" "}
          {ev.etapas
            .map((e) => `${ETAPA_LABEL[e.etapa] || e.etapa}: ${e.pct}%`)
            .join(" · ")}
        </p>
      )}
    </div>
  );
}

// ── Vista principal ──────────────────────────────────────────────────────────
export function Zona360View({ toast: tp, navigate }) {
  const ft = useToast();
  const toast = tp || ft?.toast || (() => {});
  const [ni, setNi] = useState(false);
  const [d, setD] = useState(null);
  const [loading, setLoading] = useState(true);
  const [ev, setEv] = useState(null); // jugada abierta en modal
  const [desabOpen, setDesabOpen] = useState(false); // reporte de desabastecimiento
  const [tileModal, setTileModal] = useState(null); // detalle del tile clicado
  const [informeBusy, setInformeBusy] = useState(false);

  // Informe ejecutivo: consolida el backend, se abre como ventana imprimible
  // (Chrome → Guardar como PDF). La ventana se abre ANTES del await para que
  // el bloqueador de popups la respete (gesto del usuario).
  const generarInforme = async () => {
    const win = window.open("", "_blank");
    if (!win) { toast("Permite las ventanas emergentes para generar el informe.", "warning"); return; }
    win.document.write("<title>Generando informe…</title><p style='font-family:sans-serif;padding:30px'>⏳ Consolidando tu estudio de mercado (mapas + IA)… unos segundos.</p>");
    setInformeBusy(true);
    try {
      const inf = await fetchInformeData();
      if (inf.error) { win.close(); toast(inf.error, "warning"); return; }
      win.document.open();
      win.document.write(htmlInforme(inf));
      win.document.close();
    } catch (e) {
      win.close();
      toast(e.message, "warning");
    } finally { setInformeBusy(false); }
  };
  const [busy, setBusy] = useState(""); // key de la jugada en acción
  const [combo, setCombo] = useState([]); // jugadas seleccionadas para el combo
  // Detalle completo de morbilidad (todas las CIE-10, no solo el top por edad).
  const [morbFull, setMorbFull] = useState(null);
  const [morbFullOpen, setMorbFullOpen] = useState(false);
  const [morbFullLoading, setMorbFullLoading] = useState(false);

  const load = useCallback(
    async (fresh = false) => {
      setLoading(true);
      try {
        setD(await fetchPulso(fresh));
      } catch (e) {
        if (isGate(e)) setNi(true);
        else toast(e.message, "warning");
      } finally {
        setLoading(false);
      }
    },
    [toast],
  );
  useEffect(() => {
    load();
  }, [load]);

  // "Ver todo": trae las ~122 categorías CIE-10 del distrito con su desglose
  // etario (el card solo muestra el top). Se cachea mientras no cambie el
  // distrito del pin.
  const verMorbCompleta = async () => {
    setMorbFullOpen(true);
    const e = d?.morbilidad?.edad;
    if (morbFullLoading || (morbFull && morbFull.distrito === e?.distrito)) return;
    setMorbFullLoading(true);
    try {
      const r = await fetchMorbilidadEdad({
        distrito: e?.distrito,
        provincia: e?.provincia,
        limit: 200,
      });
      if (r?.ok) setMorbFull(r);
      else {
        setMorbFullOpen(false);
        toast(r?.message || "Sin data de morbilidad", "warning");
      }
    } catch (err) {
      setMorbFullOpen(false);
      toast(err?.message || "No se pudo cargar el detalle", "warning");
    } finally {
      setMorbFullLoading(false);
    }
  };

  const decidir = async (j, estado) => {
    setBusy(j.key);
    try {
      await setJugadaEstado(j, estado);
      toast(
        estado === "aceptada"
          ? `Jugada aceptada ✓ ${j.monto ? "· " + soles(j.monto) + " al recibo del mes" : ""}`
          : `Jugada ${estado}.`,
        estado === "aceptada" ? "success" : "info",
      );
      setEv(null);
      setD((prev) =>
        prev
          ? {
              ...prev,
              jugadas: prev.jugadas
                .map((x) => (x.key === j.key ? { ...x, estado } : x))
                .filter((x) => x.estado !== "descartada"),
              tiles:
                estado === "aceptada" && j.monto
                  ? {
                      ...prev.tiles,
                      roi_mes: (Number(prev.tiles.roi_mes) || 0) + j.monto,
                    }
                  : prev.tiles,
            }
          : prev,
      );
      setCombo((prev) => prev.filter((x) => x.key !== j.key));
    } catch (e) {
      toast(e.message, "warning");
    } finally {
      setBusy("");
    }
  };

  if (ni)
    return <NotInstalled icon="🧭" title="Zona 360" navigate={navigate} />;
  if (loading && !d)
    return (
      <section className="panel span-12">
        <div className="z360-loading-shell">
          <div className="z360-loading-icons" aria-hidden="true">
            <span className="z360-dice">🎲</span>
            <span className="z360-lupa">🔎</span>
          </div>
          <div style={{ fontWeight: 800 }}>Analizando tu zona…</div>
          <div className="muted" style={{ maxWidth: 420 }}>
            Estamos cruzando stock, competencia, precios, recetadores y
            seguridad para preparar jugadas más precisas.
          </div>
        </div>
      </section>
    );
  if (!d)
    return (
      <section className="panel span-12">
        <p className="muted">
          Sin datos aún.{" "}
          <Button size="sm" onClick={() => load(true)}>
            Reintentar
          </Button>
        </p>
      </section>
    );

  const jugadas = d.jugadas || [];
  const pendientes = jugadas.filter((j) => j.estado === "pendiente");
  const aceptadas = jugadas.filter((j) => j.estado === "aceptada");
  const t = d.tiles || {};
  const toggleCombo = (j) => {
    setCombo((prev) => {
      const exists = prev.some((x) => x.key === j.key);
      if (exists) return prev.filter((x) => x.key !== j.key);
      return [...prev, j];
    });
  };
  const removeComboItem = (key) =>
    setCombo((prev) => prev.filter((x) => x.key !== key));
  const abandonCombo = () => {
    setCombo([]);
    toast("Combo abandonado. Puedes volver a armarlo más tarde.", "info");
  };
  const comboValue = combo.reduce(
    (sum, item) => sum + (Number(item.monto) || 0),
    0,
  );
  // Historial REAL del backend (zona360_jugadas): sin datos no hay barras.
  const monthlyHistory = t.roi_historial || [];
  const recommendation = buildAnalyticRecommendation(
    d,
    t,
    pendientes,
    aceptadas,
  );
  const maxHistoryValue = Math.max(1, ...monthlyHistory.map((m) => m.value));

  return (
    <section className="panel span-12">
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "flex-start",
          flexWrap: "wrap",
          gap: 12,
        }}
      >
        <div>
          <h2 style={{ margin: 0 }}>🧭 Zona 360</h2>
          <p className="muted" style={{ margin: "2px 0 0", fontSize: 12.5 }}>
            {d.location?.address ? (
              <>
                📍 {d.location.address}
                {d.location?.distrito ? <b> · {d.location.distrito}</b> : null}{" "}
                ·{" "}
              </>
            ) : null}
            jugadas de la semana con evidencia oficial — acepta, pospone o
            descarta.
          </p>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <Button size="sm" onClick={() => setDesabOpen(true)}>
            📦 Desabastecimiento
          </Button>
          <Button size="sm" variant="primary" disabled={informeBusy} onClick={generarInforme}>
            {informeBusy ? "Generando informe…" : "📄 Informe PDF"}
          </Button>
          <Button size="sm" onClick={() => load(true)} disabled={loading}>
            {loading ? "Actualizando…" : "🛰️ Actualizar"}
          </Button>
        </div>
      </div>


      {/* Sin pin de GeoMarket no hay zona: CTA imperdible ANTES de todo. La
          dirección que el usuario guarda ahí es la fuente de verdad de toda
          la app (mapa, morbilidad, rivales). */}
      {!d.location && (
        <div
          style={{
            ...CARD,
            margin: "14px 0 0",
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            flexWrap: "wrap",
            gap: 10,
            borderColor: "var(--warning)",
            background:
              "color-mix(in srgb, var(--warning) 8%, var(--panel))",
          }}
        >
          <div>
            <div style={{ fontSize: 13, fontWeight: 800 }}>
              📍 Define la dirección de tu botica
            </div>
            <div className="muted" style={{ fontSize: 11.5, marginTop: 2 }}>
              Zona 360 trabaja con la dirección que guardas en GeoMarket: sin
              ese pin no hay mapa, morbilidad ni rivales que analizar.
            </div>
          </div>
          <Button
            size="sm"
            variant="primary"
            onClick={() => navigate && navigate("geomarket_google")}
          >
            Definirla en GeoMarket →
          </Button>
        </div>
      )}

      {/* Layout de 2 columnas con ALTO FIJO y scroll interno por columna:
          izquierda = acción (score, motor, combo, jugadas); derecha = contexto
          de zona (mapa, morbilidad, tiles, cuadra). En pantallas angostas se
          apila y fluye normal. */}
      <style>{`
        .z360-cols { display: grid; grid-template-columns: minmax(0, 7fr) minmax(0, 5fr); gap: 14px; align-items: start; }
        .z360-col { min-width: 0; }
        @media (min-width: 1080px) {
          .z360-col { max-height: calc(100vh - 168px); overflow-y: auto; overscroll-behavior: contain; padding-right: 5px; scrollbar-width: thin; }
        }
        @media (max-width: 1079px) { .z360-cols { grid-template-columns: 1fr; } }
      `}</style>
      <div className="z360-cols">
        <div className="z360-col">
      {/* Score + partes */}
      <div
        style={{
          ...CARD,
          margin: "14px 0 12px",
          display: "flex",
          gap: 18,
          alignItems: "center",
          flexWrap: "wrap",
        }}
      >
        <ScoreGauge value={d.score?.value} />
        <div
          style={{
            flex: 1,
            minWidth: 190,
            display: "flex",
            flexDirection: "column",
            gap: 4,
          }}
        >
          {(d.score?.parts || []).map((p) => (
            <div
              key={p.k}
              style={{
                display: "grid",
                gridTemplateColumns: "86px 1fr 30px",
                gap: 8,
                alignItems: "center",
                fontSize: 11,
              }}
            >
              <span>{p.label}</span>
              <span
                style={{
                  height: 6,
                  background: "var(--line)",
                  borderRadius: 4,
                  overflow: "hidden",
                }}
              >
                <span
                  style={{
                    display: "block",
                    height: "100%",
                    width: `${p.v}%`,
                    background: "var(--primary)",
                    borderRadius: 4,
                  }}
                />
              </span>
              <span
                style={{
                  fontWeight: 750,
                  textAlign: "right",
                  fontVariantNumeric: "tabular-nums",
                }}
              >
                {p.v}
              </span>
            </div>
          ))}
          {!(d.score?.parts || []).length && (
            <span className="muted" style={{ fontSize: 11.5 }}>
              Aún sin fuentes suficientes: configura ubicación y sincroniza
              datos oficiales.
            </span>
          )}
        </div>
        {d.ai?.texto && (
          <div
            style={{
              flex: "1 1 240px",
              fontSize: 12.5,
              lineHeight: 1.55,
              borderLeft: "3px solid var(--primary)",
              paddingLeft: 12,
            }}
          >
            {d.ai.ia ? "✨ " : ""}
            {d.ai.texto}
          </div>
        )}
      </div>

      {/* Motor analítico + ganancias del mes */}
      <div className="z360-hero" style={{ ...CARD, margin: "14px 0 12px" }}>
        <div>
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 10,
              flexWrap: "wrap",
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <span
                className="z360-dice"
                style={{ fontSize: 24 }}
                aria-hidden="true"
              >
                🎲
              </span>
              <span
                className="z360-lupa"
                style={{ fontSize: 24 }}
                aria-hidden="true"
              >
                🔎
              </span>
            </div>
            <div>
              <div style={{ fontSize: 12.5, fontWeight: 800 }}>
                Motor analítico de jugadas
              </div>
              <div className="muted" style={{ fontSize: 11.5, marginTop: 1 }}>
                {recommendation.summary}
              </div>
            </div>
          </div>
          <div
            style={{ display: "flex", flexWrap: "wrap", gap: 6, marginTop: 10 }}
          >
            {recommendation.rules.map((rule) => (
              <span
                key={rule.label}
                style={{
                  fontSize: 10.5,
                  border: "1px solid var(--line)",
                  borderRadius: 999,
                  padding: "4px 8px",
                  background: "var(--panel-2)",
                }}
              >
                <b>{rule.label}:</b> {rule.value}
              </span>
            ))}
          </div>
        </div>
        <div className="z360-history-card">
          <div
            style={{
              fontSize: 10.8,
              fontWeight: 800,
              textTransform: "uppercase",
              letterSpacing: ".05em",
              color: "var(--muted)",
            }}
          >
            Ganancias del mes
          </div>
          <div
            style={{ fontSize: 24, fontWeight: 850, color: "var(--success)" }}
          >
            {soles(t.roi_mes)}
          </div>
          <div className="muted" style={{ fontSize: 11 }}>
            {recommendation.acceptedCount > 0
              ? `${num(recommendation.acceptedCount)} jugadas aceptadas`
              : "Sin jugadas aceptadas todavía"}
          </div>
          <div className="muted" style={{ fontSize: 9.5, marginTop: 2 }}>
            {monthlyHistory.length > 1
              ? "Historial medido mes a mes (jugadas aceptadas en el POS)."
              : "El historial se construye mes a mes con datos medidos — este es tu primer mes."}
          </div>
          <div
            style={{
              display: "flex",
              flexDirection: "column",
              gap: 7,
              marginTop: 6,
            }}
          >
            {monthlyHistory.map((m) => {
              const width =
                m.value > 0
                  ? `${Math.max(8, (m.value / maxHistoryValue) * 100)}%`
                  : "8%";
              return (
                <div key={m.label} className="z360-history-row">
                  <span
                    style={{
                      width: 54,
                      fontSize: 10,
                      fontWeight: 700,
                      textTransform: "capitalize",
                    }}
                  >
                    {m.label}
                  </span>
                  <div
                    className="z360-history-bar"
                    style={{ ["--fill-width"]: width }}
                  >
                    <span style={{ width }} />
                  </div>
                  <span
                    style={{
                      width: 58,
                      fontSize: 10,
                      fontWeight: 750,
                      textAlign: "right",
                    }}
                  >
                    {soles(m.value)}
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      </div>

      {/* Combo de jugadas */}
      <div
        style={{
          ...CARD,
          marginBottom: 12,
          display: "flex",
          flexDirection: "column",
          gap: 10,
        }}
      >
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            flexWrap: "wrap",
            gap: 8,
          }}
        >
          <div>
            <div style={{ fontSize: 12.5, fontWeight: 800 }}>
              🎯 Combo de jugadas
            </div>
            <div className="muted" style={{ fontSize: 11.5, marginTop: 2 }}>
              Combina varias jugadas para ver el impacto total y decidir si las
              ejecutas o las abandonas.
            </div>
          </div>
          <div
            style={{
              display: "flex",
              gap: 8,
              alignItems: "center",
              flexWrap: "wrap",
            }}
          >
            <span
              style={{
                fontSize: 12,
                fontWeight: 800,
                color: comboValue > 0 ? "var(--success)" : "var(--muted)",
              }}
            >
              {soles(comboValue)} total
            </span>
            {combo.length > 0 && (
              <Button size="sm" onClick={abandonCombo}>
                Abandonar combo
              </Button>
            )}
          </div>
        </div>
        {combo.length > 0 ? (
          <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
            {combo.map((item) => (
              <div
                key={item.key}
                style={{
                  border: "1px solid var(--line)",
                  borderRadius: 10,
                  padding: "8px 10px",
                  background: "var(--panel-2)",
                  display: "flex",
                  gap: 8,
                  alignItems: "center",
                }}
              >
                <span style={{ fontSize: 11.5, fontWeight: 700 }}>
                  {item.titulo}
                </span>
                <span className="muted" style={{ fontSize: 10.5 }}>
                  {item.monto != null ? soles(item.monto) : "sin monto"}
                </span>
                <button
                  onClick={() => removeComboItem(item.key)}
                  style={{
                    border: "none",
                    background: "transparent",
                    color: "var(--danger)",
                    cursor: "pointer",
                    fontWeight: 700,
                  }}
                >
                  ✕
                </button>
              </div>
            ))}
          </div>
        ) : (
          <div className="muted" style={{ fontSize: 11.5 }}>
            Selecciona jugadas para armar un combo y ver el beneficio acumulado.
          </div>
        )}
      </div>

      {/* Feed de jugadas */}
      {pendientes.length === 0 && (
        <div style={{ ...CARD, textAlign: "center", padding: "26px 14px" }}>
          <div style={{ fontSize: 30 }}>✅</div>
          <div style={{ fontWeight: 750, marginTop: 4 }}>
            Sin jugadas pendientes
          </div>
          <p className="muted" style={{ fontSize: 12, margin: "4px 0 0" }}>
            Tu zona está al día. Vuelve tras la próxima sincronización de
            fuentes.
          </p>
        </div>
      )}
      {pendientes.map((j) => (
        <div
          key={j.key}
          style={{
            display: "grid",
            gridTemplateColumns: "1fr auto auto",
            gap: 12,
            alignItems: "center",
            padding: "10px 14px",
            border: "1px solid var(--line)",
            borderLeft: `4px solid ${SEV_TONE[j.sev] || "var(--info)"}`,
            borderRadius: 12,
            background: "var(--panel)",
            marginTop: 8,
          }}
        >
          <div style={{ minWidth: 0 }}>
            <div style={{ fontSize: 13.2, fontWeight: 760, lineHeight: 1.35 }}>
              {j.icon} {j.titulo}
            </div>
            <div className="muted" style={{ fontSize: 11.3, marginTop: 1 }}>
              {j.sub}
            </div>
          </div>
          <div style={{ textAlign: "right", whiteSpace: "nowrap" }}>
            {j.monto != null ? (
              <>
                <div
                  style={{
                    fontSize: 16,
                    fontWeight: 850,
                    color: j.sev === "good" ? "var(--success)" : "var(--text)",
                  }}
                >
                  {j.sev === "good" ? "+" : ""}
                  {soles(j.monto)}
                </div>
                <div
                  className="muted"
                  style={{ fontSize: 9.5, fontWeight: 650 }}
                >
                  {j.monto_label || ""}
                </div>
              </>
            ) : null}
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            <button
              onClick={() => toggleCombo(j)}
              style={{
                border: "1px solid var(--line)",
                background: combo.some((x) => x.key === j.key)
                  ? "var(--primary-bg)"
                  : "var(--panel)",
                color: combo.some((x) => x.key === j.key)
                  ? "var(--primary)"
                  : "var(--text)",
                borderRadius: 999,
                padding: "4px 8px",
                fontSize: 10.5,
                fontWeight: 750,
                cursor: "pointer",
              }}
            >
              {combo.some((x) => x.key === j.key) ? "✓ En combo" : "+ Agregar"}
            </button>
            <Button
              size="sm"
              onClick={() =>
                j.evidencia?.tipo === "link"
                  ? navigate && navigate(j.evidencia.ir_a)
                  : setEv(j)
              }
            >
              {j.evidencia?.tipo === "link"
                ? (j.acciones?.[0] || "Ir") + " →"
                : "Evidencia →"}
            </Button>
            <button
              onClick={() => decidir(j, "descartada")}
              style={{
                border: "1px solid var(--danger-border)",
                background: "var(--panel)",
                color: "var(--danger)",
                borderRadius: 999,
                padding: "4px 8px",
                fontSize: 10.5,
                fontWeight: 750,
                cursor: "pointer",
              }}
            >
              Abandonar
            </button>
          </div>
        </div>
      ))}
      {aceptadas.length > 0 && (
        <p className="muted" style={{ fontSize: 11.5, marginTop: 10 }}>
          ✓ Aceptadas esta semana: {aceptadas.map((j) => j.titulo).join(" · ")}
        </p>
      )}


        </div>
        <div className="z360-col">
      {d.geography && <Zona360Map geography={d.geography} />}

      {/* Morbilidad por distrito */}
      {(d.morbilidad?.top?.length > 0 ||
        d.morbilidad?.edad?.etapas?.length > 0) && (
        <div
          style={{
            ...CARD,
            margin: "14px 0 12px",
            display: "flex",
            flexDirection: "column",
            gap: 8,
          }}
        >
          <div
            style={{
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              flexWrap: "wrap",
              gap: 8,
            }}
          >
            <div>
              <div style={{ fontSize: 12.5, fontWeight: 800 }}>
                🩺 Enfermedades por la zona
              </div>
              <div className="muted" style={{ fontSize: 11.5, marginTop: 2 }}>
                {d.morbilidad?.distrito
                  ? `Top de morbilidad en ${d.morbilidad.distrito}`
                  : "Top de morbilidad del distrito"}
              </div>
            </div>
            <span className="muted" style={{ fontSize: 10.5, fontWeight: 700 }}>
              {d.morbilidad?.ubigeo
                ? `UBIGEO ${d.morbilidad.ubigeo}`
                : "datos oficiales"}
            </span>
          </div>
          <div style={{ display: "grid", gap: 6 }}>
            {(d.morbilidad.top || []).map((item, index) => (
              <div
                key={`${item.codigo}-${index}`}
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  gap: 10,
                  border: "1px solid var(--line)",
                  borderRadius: 10,
                  padding: "7px 9px",
                  background: "var(--panel-2)",
                }}
              >
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontSize: 11.8, fontWeight: 740 }}>
                    {item.codigo} · {item.descripcion}
                  </div>
                </div>
                <span
                  style={{
                    fontSize: 11.8,
                    fontWeight: 800,
                    color: "var(--warning)",
                  }}
                >
                  {num(item.atenciones)} at.
                </span>
              </div>
            ))}
          </div>

          {/* Por etapa de vida (scraping REUNIS): a quién le vendes en tu
              distrito — cada barra trae su top de diagnósticos como tooltip. */}
          {d.morbilidad?.edad?.etapas?.length > 0 && (
            <div
              style={{
                marginTop: 4,
                borderTop: "1px dashed var(--line)",
                paddingTop: 8,
                display: "grid",
                gap: 5,
              }}
            >
              <div
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  gap: 8,
                  flexWrap: "wrap",
                }}
              >
                <span style={{ fontSize: 11.8, fontWeight: 800 }}>
                  👶🧓 Casos por edad · {d.morbilidad.edad.distrito}
                  {d.morbilidad.edad.provincia &&
                    d.morbilidad.edad.provincia !== "LIMA" && (
                      <span className="muted"> ({d.morbilidad.edad.provincia})</span>
                    )}
                </span>
                <span
                  style={{ display: "flex", alignItems: "center", gap: 8 }}
                >
                  <span
                    className="muted"
                    style={{ fontSize: 10.5, fontWeight: 700 }}
                  >
                    REUNIS {d.morbilidad.edad.anio} ·{" "}
                    {num(d.morbilidad.edad.total)} casos
                  </span>
                  <button
                    type="button"
                    onClick={verMorbCompleta}
                    style={{
                      border: "1px solid var(--line-strong)",
                      background: "var(--panel)",
                      color: "var(--primary)",
                      borderRadius: 999,
                      padding: "3px 10px",
                      fontSize: 10.5,
                      fontWeight: 800,
                      cursor: "pointer",
                    }}
                  >
                    {morbFullLoading ? "Cargando…" : "Ver todo →"}
                  </button>
                </span>
              </div>
              {d.morbilidad.edad.etapas.map((e) => {
                const top1 = e.top?.[0];
                return (
                  <div
                    key={e.etapa}
                    title={(e.top || [])
                      .map((t) => `${t.codigo} ${t.descripcion} — ${num(t.casos)}`)
                      .join("\n")}
                    style={{
                      display: "grid",
                      gridTemplateColumns: "52px 1fr auto",
                      alignItems: "center",
                      gap: 8,
                    }}
                  >
                    <span style={{ fontSize: 10.8, fontWeight: 800 }}>
                      {ETAPA_LABEL[e.etapa] || e.etapa}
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
                          background:
                            "color-mix(in srgb, var(--primary) 75%, transparent)",
                          borderRadius: 6,
                        }}
                      />
                      {top1 && (
                        <span
                          className="muted"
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
                          {top1.codigo} · {top1.descripcion}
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
          )}

          {/* Semáforo de cobertura: qué enfermedades top puedes atender con
              tu inventario (detalle completo en la jugada 🩺 del feed). */}
          {d.morbilidad?.cobertura?.items?.length > 0 && (
            <div
              style={{
                marginTop: 4,
                borderTop: "1px dashed var(--line)",
                paddingTop: 8,
              }}
            >
              <div
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  gap: 8,
                  flexWrap: "wrap",
                  marginBottom: 6,
                }}
              >
                <span style={{ fontSize: 11.8, fontWeight: 800 }}>
                  💊 ¿Tienes con qué atenderlas?
                </span>
                <span className="muted" style={{ fontSize: 10.5, fontWeight: 700 }}>
                  {d.morbilidad.cobertura.generado_por}
                </span>
              </div>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                {d.morbilidad.cobertura.items.map((it) => {
                  const tone = COB_TONE[it.cobertura] || COB_TONE.parcial;
                  return (
                    <span
                      key={it.codigo}
                      title={`${it.descripcion}\nTienes: ${(it.productos || []).join(", ") || "—"}${it.faltantes?.length ? `\nFaltaría (IA): ${it.faltantes.join(", ")}` : ""}`}
                      style={{
                        fontSize: 10.5,
                        fontWeight: 750,
                        border: "1px solid var(--line)",
                        borderRadius: 999,
                        padding: "3px 9px",
                        background: "var(--panel-2)",
                        color: tone.color,
                        cursor: "help",
                      }}
                    >
                      {tone.icon} {it.codigo}
                    </span>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Tiles */}
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))",
          gap: 1,
          background: "var(--line)",
          border: "1px solid var(--line)",
          borderRadius: 12,
          overflow: "hidden",
          marginBottom: 12,
        }}
      >
        {[
          t.tiene_match_digemid
            ? {
                k: "margen",
                l: "Margen dormido",
                v: soles(t.margen_dormido),
                s: `${num(t.margen_dormido_n)} productos bajo la zona`,
              }
            : t.tiene_import_digemid
              ? {
                  l: "Margen dormido",
                  v: "–",
                  s: `${num(t.digemid_filas)} precios importados ✓ · falta emparejar`,
                }
              : {
                  l: "Margen dormido",
                  v: "–",
                  s: "importa DIGEMID para activarlo",
                },
          {
            k: "riesgo",
            l: "Venta en riesgo",
            v: soles(t.venta_en_riesgo),
            s: `${num(t.venta_en_riesgo_n)} quiebres próximos`,
          },
          {
            k: "recetadores",
            l: "Recetadores",
            v: num(t.recetadores_500m),
            s: `a ≤500 m · ${num(t.recetadores_distrito)} en ${t.distrito || "tu distrito"}`,
            tone: "var(--success)",
          },
          t.rivales_tiene_geo
            ? {
                k: "rivales",
                l: "Boticas rivales",
                v: num(t.rivales_1km),
                s: t.rivales_top?.[0]
                  ? `la más cercana: ${t.rivales_top[0].nombre.slice(0, 22)}`
                  : "ninguna geocodificada a ≤1 km",
              }
            : {
                l: "Boticas rivales",
                v: "–",
                s: "geocodifica direcciones en Precios de Mercado",
              },
          {
            k: "recibo",
            l: "Recibo del mes",
            v: soles(t.roi_mes),
            s: `${num(aceptadas.length)} jugadas aceptadas`,
            tone: "var(--success)",
          },
        ].map((x) => (
          <div
            key={x.l}
            onClick={x.k ? () => setTileModal(x.k) : undefined}
            title={x.k ? "Ver el detalle de este número" : undefined}
            style={{
              background: "var(--panel)",
              padding: "10px 13px",
              cursor: x.k ? "pointer" : "default",
            }}
          >
            <div
              style={{
                fontSize: 9.8,
                fontWeight: 750,
                textTransform: "uppercase",
                letterSpacing: ".05em",
                color: "var(--muted)",
              }}
            >
              {x.l}
              {x.k ? (
                <span style={{ marginLeft: 5, color: "var(--primary)" }}>ⓘ</span>
              ) : null}
            </div>
            <div
              style={{
                fontSize: 20,
                fontWeight: 850,
                marginTop: 1,
                color: x.tone || "var(--text)",
              }}
            >
              {x.v}
            </div>
            <div className="muted" style={{ fontSize: 10.5 }}>
              {x.s}
            </div>
          </div>
        ))}
      </div>


      {/* Tu cuadra: rivales y recetadores con NOMBRE (regla: nunca un conteo sin su lista) */}
      {((t.rivales_top || []).length > 0 ||
        (t.recetadores_top || []).length > 0) && (
        <div
          style={{
            ...CARD,
            padding: "10px 14px",
            marginBottom: 14,
            display: "flex",
            flexDirection: "column",
            gap: 7,
          }}
        >
          {(t.rivales_top || []).length > 0 && (
            <div
              style={{
                display: "flex",
                alignItems: "baseline",
                gap: 8,
                flexWrap: "wrap",
              }}
            >
              <span
                style={{ fontSize: 11, fontWeight: 800, whiteSpace: "nowrap" }}
              >
                🥊 Rivales cerca
              </span>
              {t.rivales_top.map((r, i) => (
                <span
                  key={i}
                  style={{
                    fontSize: 10.5,
                    border: "1px solid var(--line)",
                    borderRadius: 8,
                    padding: "2px 8px",
                  }}
                >
                  {r.marcada ? "⭐ " : ""}
                  <b>{r.nombre.slice(0, 34)}</b>{" "}
                  <span className="muted">· {num(r.distance)} m</span>
                </span>
              ))}
              <button
                onClick={() => navigate && navigate("market_prices")}
                style={{
                  background: "none",
                  border: "none",
                  color: "var(--primary)",
                  fontSize: 10.5,
                  fontWeight: 650,
                  cursor: "pointer",
                  padding: 0,
                }}
              >
                ver en Precios →
              </button>
            </div>
          )}
          {(t.recetadores_top || []).length > 0 && (
            <div
              style={{
                display: "flex",
                alignItems: "baseline",
                gap: 8,
                flexWrap: "wrap",
              }}
            >
              <span
                style={{ fontSize: 11, fontWeight: 800, whiteSpace: "nowrap" }}
              >
                🏥 Recetadores
              </span>
              {t.recetadores_top.map((r, i) => (
                <span
                  key={i}
                  style={{
                    fontSize: 10.5,
                    border: "1px solid var(--line)",
                    borderRadius: 8,
                    padding: "2px 8px",
                  }}
                >
                  <b>{r.name?.slice(0, 34)}</b>{" "}
                  <span className="muted">· {num(r.distance)} m</span>
                </span>
              ))}
              <button
                onClick={() => navigate && navigate("official_data")}
                style={{
                  background: "none",
                  border: "none",
                  color: "var(--primary)",
                  fontSize: 10.5,
                  fontWeight: 650,
                  cursor: "pointer",
                  padding: 0,
                }}
              >
                ver los {num(t.recetadores_distrito)} →
              </button>
            </div>
          )}
        </div>
      )}


        </div>
      </div>

      {/* Modal de morbilidad completa (todas las CIE-10 por edad) */}
      {morbFullOpen && (
        <Modal
          title={`🩺 Morbilidad completa · ${morbFull?.distrito ? morbFull.distrito : d.morbilidad?.edad?.distrito || ""}`}
          onClose={() => setMorbFullOpen(false)}
        >
          {morbFull && !morbFullLoading ? (
            <MorbilidadDetalle
              data={morbFull}
              cobertura={d.morbilidad?.cobertura}
              toast={toast}
            />
          ) : (
            <p className="muted" style={{ fontSize: 12 }}>
              Cargando el detalle completo…
            </p>
          )}
        </Modal>
      )}

      {/* Modal de evidencia */}
      {ev && (
        <Modal
          title={`${ev.icon} Evidencia · ${ev.titulo}`}
          onClose={() => setEv(null)}
        >
          {ev.evidencia?.tipo === "precios" && (
            <EvidPrecios ev={ev.evidencia} />
          )}
          {ev.evidencia?.tipo === "stock" && <EvidStock ev={ev.evidencia} />}
          {ev.evidencia?.tipo === "horario" && (
            <EvidHorario ev={ev.evidencia} />
          )}
          {ev.evidencia?.tipo === "morbilidad" && (
            <EvidMorbilidad ev={ev.evidencia} />
          )}
          <div
            style={{ display: "flex", gap: 8, marginTop: 16, flexWrap: "wrap" }}
          >
            <Button
              size="sm"
              variant="primary"
              disabled={busy === ev.key}
              onClick={() => decidir(ev, "aceptada")}
            >
              {ev.acciones?.[0] || "Aceptar"}
            </Button>
            <Button
              size="sm"
              disabled={busy === ev.key}
              onClick={() => decidir(ev, "pospuesta")}
            >
              Posponer
            </Button>
            <Button
              size="sm"
              disabled={busy === ev.key}
              onClick={() => decidir(ev, "descartada")}
            >
              Descartar
            </Button>
          </div>
        </Modal>
      )}

      {/* Detalle del tile clicado: qué registros componen el número */}
      {tileModal && (
        <Modal
          title={
            tileModal === "margen" ? "💰 Margen dormido — los productos"
            : tileModal === "riesgo" ? "⚠️ Venta en riesgo — los quiebres"
            : tileModal === "recetadores" ? "🏥 Recetadores a ≤500 m"
            : tileModal === "rivales" ? "🥊 Boticas rivales a ≤1 km"
            : "🧾 Recibo del mes — jugadas aceptadas"
          }
          onClose={() => setTileModal(null)}
        >
          {tileModal === "margen" && (
            <div>
              <p className="muted" style={{ fontSize: 10.5, margin: "0 0 8px" }}>
                Productos tuyos por debajo de la mediana de su ámbito (por unidad, match alta). La suma de la columna final es el S/ del tile.
              </p>
              {(d.tiles_detalle?.margen || []).map((p) => (
                <div key={p.product_id} style={{ display: "grid", gridTemplateColumns: "1fr auto auto", gap: 10, alignItems: "center", fontSize: 11.5, padding: "6px 0", borderBottom: "1px solid var(--line)" }}>
                  <span style={{ fontWeight: 650 }}>{p.name}<span className="muted" style={{ display: "block", fontSize: 9.5 }}>{p.ambito_label}</span></span>
                  <span className="muted" style={{ whiteSpace: "nowrap" }}>S/ {Number(p.price).toFixed(2)} vs S/ {Number(p.mediana).toFixed(2)}</span>
                  <span style={{ fontWeight: 750, color: "var(--success)", whiteSpace: "nowrap" }}>+{soles(p.monto_mes)}/mes</span>
                </div>
              ))}
              {!(d.tiles_detalle?.margen || []).length && <p className="muted" style={{ fontSize: 11.5 }}>Sin productos bajo la mediana con los filtros de honestidad activos.</p>}
            </div>
          )}
          {tileModal === "riesgo" && (
            <div>
              <p className="muted" style={{ fontSize: 10.5, margin: "0 0 8px" }}>
                Productos que rotan y se te acaban en ≤7 días. La suma de "en juego" (2 semanas de venta) es el S/ del tile.
              </p>
              {(d.desabastecimiento?.quiebres || []).map((q) => (
                <div key={q.product_id} style={{ display: "grid", gridTemplateColumns: "1fr auto auto", gap: 10, alignItems: "center", fontSize: 11.5, padding: "6px 0", borderBottom: "1px solid var(--line)" }}>
                  <span style={{ fontWeight: 650 }}>{q.name}</span>
                  <span style={{ color: "var(--danger)", fontWeight: 750, whiteSpace: "nowrap" }}>{num(q.cobertura_dias)} días</span>
                  <span style={{ fontWeight: 750, whiteSpace: "nowrap" }}>{soles(q.monto)} en juego</span>
                </div>
              ))}
            </div>
          )}
          {tileModal === "recetadores" && (
            <div>
              <p className="muted" style={{ fontSize: 10.5, margin: "0 0 8px" }}>
                IPRESS oficiales (RENIPRESS) a ≤500 m de tu pin — generan las recetas de tu zona. En el distrito hay {num(t.recetadores_distrito)}.
              </p>
              {(t.recetadores_all || []).map((r, i) => (
                <div key={i} style={{ display: "grid", gridTemplateColumns: "1fr auto auto", gap: 10, alignItems: "center", fontSize: 11.5, padding: "6px 0", borderBottom: "1px solid var(--line)" }}>
                  <span style={{ fontWeight: 650 }}>{r.name}</span>
                  <span className="muted">{r.category || "—"}</span>
                  <span style={{ fontWeight: 750, whiteSpace: "nowrap" }}>{num(r.distance)} m</span>
                </div>
              ))}
              <button onClick={() => { setTileModal(null); navigate && navigate("official_data"); }}
                style={{ background: "none", border: "none", color: "var(--primary)", fontSize: 11.5, fontWeight: 650, cursor: "pointer", padding: 0, marginTop: 8 }}>
                ver los {num(t.recetadores_distrito)} del distrito en Datos Oficiales →
              </button>
            </div>
          )}
          {tileModal === "rivales" && (
            <div>
              <p className="muted" style={{ fontSize: 10.5, margin: "0 0 8px" }}>
                Boticas del observatorio DIGEMID geocodificadas a ≤1.5 km (⭐ = marcadas por ti como competencia). El tile cuenta las de ≤1 km.
              </p>
              {(t.rivales_top || []).map((r, i) => (
                <div key={i} style={{ display: "grid", gridTemplateColumns: "1fr auto auto", gap: 10, alignItems: "center", fontSize: 11.5, padding: "6px 0", borderBottom: "1px solid var(--line)" }}>
                  <span style={{ fontWeight: 650 }}>{r.marcada ? "⭐ " : ""}{r.nombre}</span>
                  <span className="muted">{r.distrito || ""}</span>
                  <span style={{ fontWeight: 750, whiteSpace: "nowrap" }}>{num(r.distance)} m</span>
                </div>
              ))}
              <button onClick={() => { setTileModal(null); navigate && navigate("market_prices"); }}
                style={{ background: "none", border: "none", color: "var(--primary)", fontSize: 11.5, fontWeight: 650, cursor: "pointer", padding: 0, marginTop: 8 }}>
                ver todas en Precios de Mercado →
              </button>
            </div>
          )}
          {tileModal === "recibo" && (
            <div>
              <p className="muted" style={{ fontSize: 10.5, margin: "0 0 8px" }}>
                Jugadas aceptadas en los últimos 30 días — la suma de sus montos es el recibo. Se contrasta contra el POS al cierre de mes.
              </p>
              {(d.tiles_detalle?.recibo || []).map((r, i) => (
                <div key={i} style={{ display: "grid", gridTemplateColumns: "1fr auto auto", gap: 10, alignItems: "center", fontSize: 11.5, padding: "6px 0", borderBottom: "1px solid var(--line)" }}>
                  <span style={{ fontWeight: 650 }}>{r.titulo}</span>
                  <span className="muted" style={{ whiteSpace: "nowrap" }}>{r.fecha}</span>
                  <span style={{ fontWeight: 750, color: "var(--success)", whiteSpace: "nowrap" }}>{soles(r.monto)}</span>
                </div>
              ))}
              {!(d.tiles_detalle?.recibo || []).length && <p className="muted" style={{ fontSize: 11.5 }}>Aún no aceptas jugadas este mes — cuando aceptes una, su monto entra aquí.</p>}
            </div>
          )}
        </Modal>
      )}

      {/* Reporte de desabastecimiento de la zona */}
      {desabOpen && (
        <Modal title="📦 Desabastecimiento de tu zona" onClose={() => setDesabOpen(false)}>
          {(() => {
            const des = d.desabastecimiento || {};
            const quiebres = des.quiebres || [];
            const escasez = des.escasez?.items || [];
            return (
              <div>
                <div style={{ fontSize: 12.5, fontWeight: 780, marginBottom: 6 }}>
                  ⚠️ Tus quiebres próximos ({num(quiebres.length)})
                </div>
                {quiebres.length === 0 && (
                  <p className="muted" style={{ fontSize: 11.5 }}>
                    Sin quiebres detectados en lo que rota (guardarraíl: ≥21 días de historia de venta).
                  </p>
                )}
                {quiebres.map((q) => (
                  <div key={q.product_id} style={{ padding: "6px 0", borderBottom: "1px solid var(--line)" }}>
                    <div style={{ display: "grid", gridTemplateColumns: "1fr auto auto auto", gap: 10, alignItems: "center", fontSize: 11.5 }}>
                      <span style={{ fontWeight: 650 }}>{q.name}</span>
                      <span style={{ color: "var(--danger)", fontWeight: 750, whiteSpace: "nowrap" }}>{num(q.cobertura_dias)} días</span>
                      <span className="muted" style={{ whiteSpace: "nowrap" }}>pide {num(q.pedido_sugerido)} u.</span>
                      <span style={{ fontWeight: 750, whiteSpace: "nowrap" }}>{soles(q.monto)} en juego</span>
                    </div>
                    {(q.quienes || []).length > 0 && (
                      <div style={{ display: "flex", gap: 5, flexWrap: "wrap", marginTop: 4, alignItems: "baseline" }}>
                        <span className="muted" style={{ fontSize: 9.5, fontWeight: 700 }}>si no lo tienes, van a:</span>
                        {q.quienes.map((w, i) => (
                          <span key={i} style={{ fontSize: 9.5, border: "1px solid var(--line)", borderRadius: 7, padding: "1px 7px" }}>
                            {w.nombre.slice(0, 30)}{w.distance != null ? <span className="muted"> · {num(w.distance)} m</span> : null}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                ))}

                <div style={{ fontSize: 12.5, fontWeight: 780, margin: "16px 0 6px" }}>
                  💎 Escasos en {des.escasez?.ambito_label || "tu zona"} — y TÚ los tienes ({num(escasez.length)})
                </div>
                <p className="muted" style={{ fontSize: 10.5, margin: "0 0 6px" }}>
                  Productos de tu catálogo con stock que solo 1-2 boticas cercanas reportan al observatorio DIGEMID: poca competencia real para capturar demanda. (Cero reportes no se lista: podría ser solo ausencia en el observatorio.)
                </p>
                {escasez.length === 0 && (
                  <p className="muted" style={{ fontSize: 11.5 }}>Sin señales de escasez aprovechable con los datos actuales.</p>
                )}
                {escasez.map((e2) => (
                  <div key={e2.product_id} style={{ padding: "6px 0", borderBottom: "1px solid var(--line)" }}>
                    <div style={{ display: "grid", gridTemplateColumns: "1fr auto auto", gap: 10, alignItems: "center", fontSize: 11.5 }}>
                      <span style={{ fontWeight: 650 }}>{e2.name}</span>
                      <span className="muted" style={{ whiteSpace: "nowrap" }}>tu stock: {num(e2.stock)}</span>
                      <span style={{ fontWeight: 750, color: "var(--success)", whiteSpace: "nowrap" }}>{num(e2.n_boticas)} botica{e2.n_boticas === 1 ? "" : "s"} cerca</span>
                    </div>
                    {(e2.quienes || []).length > 0 && (
                      <div style={{ display: "flex", gap: 5, flexWrap: "wrap", marginTop: 4, alignItems: "baseline" }}>
                        <span className="muted" style={{ fontSize: 9.5, fontWeight: 700 }}>solo lo reportan:</span>
                        {e2.quienes.map((w, i) => (
                          <span key={i} style={{ fontSize: 9.5, border: "1px solid var(--line)", borderRadius: 7, padding: "1px 7px" }}>
                            {w.nombre.slice(0, 30)}{w.distance != null ? <span className="muted"> · {num(w.distance)} m</span> : null}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                ))}
                <p className="muted" style={{ fontSize: 10, marginTop: 10 }}>
                  Fuentes: tu POS (90 días) + Observatorio DIGEMID (match alta, {des.escasez?.ambito_label || "tu zona"}). Las IPRESS moradas del mapa marcan dónde se generan las recetas.
                </p>
              </div>
            );
          })()}
        </Modal>
      )}
    </section>
  );
}
