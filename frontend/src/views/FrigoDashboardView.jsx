import React, { useCallback, useEffect, useState } from 'react';
import { apiFetch, Button, money, useToast, useDialog } from '../core/shared.jsx';
import { Kpi } from '../components/ui.jsx';
import { GoalGaugeCard } from '../components/GoalGauge.jsx';
import { fetchFrigoDashboard } from '../services/frigoService.js';
import { fetchFrigoTopVendidos } from '../services/frigoReportsService.js';

// Panel de frío del frigorífico. FEFO y ocupación son datos reales de los lotes.
const C = { crit: '#dc2626', warn: '#d97706', ok: '#059669', cong: '#2563eb', refr: '#0d9488' };
const nf = (n) => new Intl.NumberFormat('es-PE').format(Math.round(n || 0));

export function FrigoDashboardView({ toast: tp }) {
  const ft = useToast();
  const { dialog, dialogEl } = useDialog();
  const toast = tp || ft?.toast || (() => {});
  const [d, setD] = useState(null);
  const [loading, setLoading] = useState(true);
  const [top, setTop] = useState(null);

  const load = useCallback(async () => {
    setLoading(true);
    try { setD(await fetchFrigoDashboard()); }
    catch (e) { toast(e.message || 'No se pudo cargar el panel.', 'warning'); }
    finally { setLoading(false); }
    try { setTop(await fetchFrigoTopVendidos(30)); }
    catch (e) { /* panel opcional: si falla, el resto del dashboard sigue */ }
  }, [toast]);
  useEffect(() => { load(); }, [load]);

  const k = d?.kpis || {};
  return (
    <section className="panel span-12 frigo">
      {dialogEl}
      <style>{CSS}</style>
      <div className="fg-head">
        <p className="muted">Stock, ocupación de cámaras y ventas de tu frigorífico en un vistazo.</p>
        <Button size="sm" onClick={load} disabled={loading}>{loading ? 'Cargando…' : '↻ Actualizar'}</Button>
      </div>

      {/* ── Meta mensual: mismo mecanismo y misma animación que el resto de
          verticales; el dato lo arma MonthlyGoal::block() en el backend. ── */}
      <GoalGaugeCard
        goal={d?.goal || null}
        labels={{
          titulo: 'Meta de ventas del mes',
          vacio: 'Define una meta mensual para ver aquí cómo va el frigorífico frente a lo esperado.',
        }}
        onEdit={async () => {
          const raw = await dialog.prompt({
            icon: '🎯',
            title: 'Meta de ventas del mes',
            label: 'Monto en S/',
            type: 'number',
            defaultValue: d?.goal?.monthly ?? '',
            hint: 'Déjala en 0 para quitar la meta.',
            confirmText: 'Guardar meta',
          });
          if (raw === null) return;
          const amount = Number(String(raw).replace(/[^0-9.]/g, ''));
          if (Number.isNaN(amount)) { toast('Monto inválido', 'warning'); return; }
          try {
            await apiFetch('/reports/monthly-goal', { method: 'POST', body: JSON.stringify({ amount }) });
            load();
          } catch (e) { toast(e.message || 'No se pudo guardar la meta', 'warning'); }
        }}
        // Meta cumplida: el reinicio a 0 solo ocurre si el usuario lo acepta acá.
        onNewGoal={async () => {
          try {
            await apiFetch('/reports/monthly-goal', { method: 'POST', body: JSON.stringify({ amount: 0 }) });
          } catch (e) { toast(e.message || 'No se pudo reiniciar la meta', 'warning'); return; }
          const raw = await dialog.prompt({
            icon: '🎉',
            title: '¡Meta cumplida!',
            text: 'La meta volvió a cero. Define la del próximo periodo cuando quieras.',
            label: 'Nueva meta en S/',
            type: 'number',
            placeholder: 'Ej. 20000',
            confirmText: 'Definir meta',
            cancelText: 'Ahora no',
          });
          if (raw !== null) {
            const amount = Number(String(raw).replace(/[^0-9.]/g, ''));
            if (!Number.isNaN(amount) && amount > 0) {
              try {
                await apiFetch('/reports/monthly-goal', { method: 'POST', body: JSON.stringify({ amount }) });
              } catch (e) { toast(e.message || 'No se pudo guardar la meta', 'warning'); }
            }
          }
          load();
        }}
      />

      <div className="kpi-grid">
        <Kpi title="Stock en cámaras" value={nf(k.kg_total)} detail="kilos en total" />
        <Kpi title="Lotes con trazabilidad" value={nf(k.lotes)} detail="lotes controlados" />
        <Kpi
          title="Ocupación máx."
          value={`${k.ocupacion_max || 0}%`}
          detail={k.ocupacion_max >= 85 ? 'cámara cerca del límite' : 'capacidad en orden'}
          tone={k.ocupacion_max >= 85 ? 'danger' : 'success'}
        />
      </div>

      {loading ? <p className="muted" style={{ padding: 20 }}>Cargando…</p> : d && (
        <div className="fg-grid">
          <Panel title="🥩 Stock por categoría" sub="Kilos, valor y rotación por tipo de producto.">
            <Categoria data={d.por_categoria} />
          </Panel>
          <Panel title="🥧 Ocupación de cámaras" sub="Kilos vs capacidad de cada cámara.">
            <Occupancy camaras={d.camaras} />
          </Panel>
          <Panel title="🔥 Top 10 más vendidos" sub="Los productos que más se vendieron en 30 días y cuánto queda.">
            <TopVendidos data={top?.productos} />
          </Panel>
        </div>
      )}
    </section>
  );
}

function Panel({ title, sub, children }) {
  return (
    <div className="fg-panel">
      <div className="fg-panel-head"><div className="t">{title}</div><div className="s">{sub}</div></div>
      {children}
    </div>
  );
}

// ── Stock por categoría: kilos + valor S/ + S//kg + rotación (datos reales) ──
const PALETTE = ['#2563eb', '#0d9488', '#0e7490', '#7c3aed', '#c2410c', '#059669', '#b45309', '#be185d'];
// Color estable POR NOMBRE de categoría: antes salía del índice de la fila, así
// que una categoría cambiaba de color en cuanto cambiaba su posición.
const catColor = (nombre) => {
  let h = 0;
  for (let i = 0; i < String(nombre).length; i++) h = (h * 31 + String(nombre).charCodeAt(i)) >>> 0;
  return PALETTE[h % PALETTE.length];
};

// El % de rotación mide cuánto de lo COMPRADO ya se vendió (comprado = stock +
// vendido): "de 100 kg que traje, ya vendí 70". Verde vende bien, rojo está parado.
const rotColor = (pct) => (pct >= 60 ? C.ok : pct >= 30 ? C.warn : C.crit);
function Categoria({ data }) {
  const rows = (data || [])
    .map((r) => {
      const comprado = r.comprado_kg ?? ((r.kg || 0) + (r.vendido_kg || 0));
      return { ...r, comprado, pct: comprado > 0 ? Math.round(((r.vendido_kg || 0) / comprado) * 100) : 0 };
    })
    .sort((a, b) => b.pct - a.pct);
  const max = Math.max(...rows.map((r) => r.kg), 1);
  return (
    <div className="chart occ">
      {rows.map((r, i) => (
        <div key={i} className="occ-row">
          <div className="occ-top">
            <span>{r.categoria}</span>
            <span className="occ-kg">
              <b>{nf(r.kg)} kg</b>
              <em className="occ-rot" style={{ color: rotColor(r.pct) }}>{r.pct}% vendido</em>
            </span>
          </div>
          {/* min 2% para que una categoría con poco stock no desaparezca */}
          <div className="occ-bar"><span style={{ width: `${Math.max(2, (r.kg / max) * 100)}%`, background: catColor(r.categoria) }} /></div>
          <div className="occ-sub muted">{money(r.valor)} en inventario · {money(r.kg > 0 ? r.valor / r.kg : 0)} / kg</div>
        </div>
      ))}
      {rows.length === 0 && <p className="muted">Sin stock registrado.</p>}
      {rows.length > 0 && <p className="fg-rot-n muted">El % indica cuánto de lo comprado en 30 días ya se vendió.</p>}
    </div>
  );
}

// ── Ocupación por cámara: barras horizontales con semáforo ──
function Occupancy({ camaras }) {
  return (
    <div className="chart occ">
      {(camaras || []).map((c, i) => {
        const col = c.pct >= 85 ? C.crit : c.pct >= 70 ? C.warn : C.ok;
        return (
          <div key={i} className="occ-row">
            <div className="occ-top"><span>{c.camara}</span><b>{c.pct}%</b></div>
            <div className="occ-bar"><span style={{ width: `${Math.min(100, c.pct)}%`, background: col }} /></div>
            <div className="occ-sub muted">{nf(c.kg)} de {nf(c.capacidad)} kg</div>
          </div>
        );
      })}
      {(!camaras || !camaras.length) && <p className="muted">Sin lotes en cámaras.</p>}
    </div>
  );
}

// ── Top 10 más vendidos: kg disponibles + semáforo (rojo <50kg, ámbar <100kg) ──
const NIVEL_COLOR = { sin_stock: C.crit, critico: C.crit, alerta: C.warn, ok: C.ok };
function TopVendidos({ data }) {
  const rows = data || [];
  if (data === undefined) return <p className="muted">Cargando…</p>;
  return (
    <div className="chart fg-top">
      {rows.map((r, i) => (
        <div key={i} className="fg-top-row">
          <div className="fg-top-rank">{i + 1}</div>
          <div className="fg-top-nm">
            <span>{r.producto}</span>
            <small className="muted">Vendido: {nf(r.vendido_kg)} kg (30 días)</small>
          </div>
          <div className="fg-top-stock" style={{ color: NIVEL_COLOR[r.nivel] || C.ok }}>
            <b>{nf(r.stock_kg)} kg</b>
            <small>{r.mensaje}</small>
          </div>
        </div>
      ))}
      {rows.length === 0 && <p className="muted">Sin ventas registradas en los últimos 30 días.</p>}
    </div>
  );
}

const CSS = `
.frigo .fg-head { display:flex; justify-content:space-between; align-items:flex-start; flex-wrap:wrap; gap:12px; }
.frigo .fg-head h2 { margin:0; } .frigo .fg-head p { margin:3px 0 0; font-size:12.5px; }
.frigo .kpi-grid > .kpi > strong { font-size:20px; }
.frigo .fg-grid { display:grid; grid-template-columns:1fr 1fr; gap:14px; }
.frigo .fg-panel { border:1px solid var(--line); border-radius:14px; padding:14px 16px; background:var(--panel,var(--bg)); }
.frigo .fg-panel-head .t { font-weight:700; font-size:13.5px; }
.frigo .fg-panel-head .s { font-size:11px; color:var(--muted,#888); margin:1px 0 10px; }
.frigo .chart svg { display:block; }
.frigo .chart .grid { stroke:var(--line); stroke-width:1; opacity:.5; }
.frigo .chart .ax { fill:var(--muted,#888); font-size:8px; }
.frigo .legend { display:flex; flex-wrap:wrap; gap:10px; margin-top:8px; font-size:11px; color:var(--muted,#888); align-items:center; }
.frigo .legend i { display:inline-block; width:9px; height:9px; border-radius:2px; margin-right:4px; vertical-align:middle; }
.frigo .legend b { color:var(--text); } .frigo .legend em { font-style:normal; opacity:.7; }
.frigo .occ-row { margin-bottom:12px; }
.frigo .occ-top { display:flex; justify-content:space-between; font-size:12.5px; } .frigo .occ-top b { font-variant-numeric:tabular-nums; }
.frigo .occ-top .occ-kg { display:inline-flex; align-items:baseline; gap:8px; }
.frigo .occ-rot { font-style:normal; font-size:10.5px; font-weight:700; white-space:nowrap; }
.frigo .occ-bar { height:12px; border-radius:999px; background:var(--line); overflow:hidden; margin:4px 0 2px; }
.frigo .occ-bar span { display:block; height:100%; border-radius:999px; }
.frigo .occ-sub { font-size:10.5px; }
.frigo .fg-rot-n { margin:4px 0 0; font-size:11px; }
.frigo .fg-top-row { display:flex; align-items:center; gap:10px; padding:7px 0; border-bottom:1px solid var(--line); }
.frigo .fg-top-row:last-child { border-bottom:none; }
.frigo .fg-top-rank { width:18px; font-size:11px; font-weight:700; color:var(--muted,#888); text-align:right; flex:none; }
.frigo .fg-top-nm { flex:1; min-width:0; display:flex; flex-direction:column; }
.frigo .fg-top-nm span { font-size:12.5px; font-weight:600; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.frigo .fg-top-nm small { font-size:10.5px; }
.frigo .fg-top-stock { text-align:right; flex:none; display:flex; flex-direction:column; }
.frigo .fg-top-stock b { font-size:13px; font-variant-numeric:tabular-nums; }
.frigo .fg-top-stock small { font-size:10px; font-weight:600; text-transform:uppercase; letter-spacing:.02em; }
@media (max-width:720px){ .frigo .fg-grid{ grid-template-columns:1fr; } }
`;
