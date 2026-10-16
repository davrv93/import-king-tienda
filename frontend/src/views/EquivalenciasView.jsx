import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Button, money, useToast } from '../core/shared.jsx';
import { Metric, MetricRow, NotInstalled, num, isGate } from '../components/microapps/kit.jsx';
import { fetchOverview } from '../services/equivalenciasService.js';
import { CuracionPanel } from './CuracionPanel.jsx';
import { DedupPanel } from './DedupPanel.jsx';
import { useRouteTab } from '../core/routeState.js';

// Equivalencias y Ahorro — vista del MicroHub.
const TABS = [
  { id: 'ahorro', label: 'Alternativa más barata', icon: '💰' },
  { id: 'quiebre', label: 'Quiebres con sustituto', icon: '🚫' },
  { id: 'curar', label: 'Curar datos', icon: '🧹' },
  { id: 'duplicados', label: 'Duplicados', icon: '🔗' },
];

export function EquivalenciasView({ toast: tp, navigate, routeParams }) {
  const ft = useToast();
  const toast = tp || ft?.toast || (() => {});
  const [loading, setLoading] = useState(true);
  const [ni, setNi] = useState(false);
  const [ov, setOv] = useState(null);
  const [tab, setTab] = useRouteTab({ routeParams, navigate, view: 'equivalencias', defaultTab: 'ahorro' }); // pestaña en la ruta: 'equivalencias/<tab>'
  const [search, setSearch] = useState('');

  const load = useCallback(async () => {
    setLoading(true); setNi(false);
    try { setOv(await fetchOverview()); }
    catch (e) { if (isGate(e)) setNi(true); else toast(e.message, 'warning'); }
    finally { setLoading(false); }
  }, [toast]);

  useEffect(() => { load(); }, [load]);

  const r = ov?.resumen || {};
  const q = search.trim().toLowerCase();
  const match = (o, keys) => !q || keys.some((k) => String(o[k] || '').toLowerCase().includes(q));

  const baratas = useMemo(
    () => (ov?.alternativas_baratas || []).filter((x) => match(x, ['producto', 'alternativa', 'principio'])),
    [ov, q]);
  const quiebres = useMemo(
    () => (ov?.quiebres_sustituibles || []).filter((x) => match(x, ['producto', 'sustituto', 'principio'])),
    [ov, q]);

  if (ni) return <NotInstalled icon="💊" title="Equivalencias y Ahorro" navigate={navigate} />;

  const showSearch = tab === 'ahorro' || tab === 'quiebre';

  return (
    <section className="panel span-12 eq-view">
      <style>{VIEW_CSS}</style>

      <div className="eq-head">
        <div>
          <h2>💊 Equivalencias y Ahorro</h2>
          <p className="muted">
            Equivalentes de tu propio inventario: mismo principio activo, concentración y forma.
            En caja sugiere un sustituto cuando falta stock y la alternativa más barata cuando sí lo hay.
          </p>
        </div>
        <Button size="sm" onClick={load} disabled={loading}>{loading ? 'Cargando…' : '↻ Actualizar'}</Button>
      </div>

      {ov && (
        <div className="eq-metrics">
          <MetricRow>
            <Metric label="Productos evaluados" value={num(r.productos_evaluados)} />
            <Metric label="Con alternativa más barata" value={num(r.con_alternativa_mas_barata)} tone="var(--success)" />
            <Metric label="Quiebres con sustituto" value={num(r.quiebres_con_sustituto)} tone="var(--warning)" />
          </MetricRow>
          {!r.catalogo_digemid_cargado && (
            <p className="eq-warn">⚠️ El catálogo DIGEMID no está cargado en este entorno: las equivalencias se calculan por tu campo de principio activo.</p>
          )}
        </div>
      )}

      <div className="eq-tabs">
        {TABS.map((t) => (
          <button key={t.id} className={`eq-tab${tab === t.id ? ' on' : ''}`} onClick={() => setTab(t.id)}>
            <span>{t.icon}</span>{t.label}
          </button>
        ))}
        {showSearch && (
          <div className="eq-search">
            <span>🔎</span>
            <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Filtrar por producto o principio…" />
            {search && <button onClick={() => setSearch('')} aria-label="Limpiar">×</button>}
          </div>
        )}
      </div>

      {tab === 'curar' && <CuracionPanel toast={toast} />}

      {tab === 'duplicados' && <DedupPanel toast={toast} />}

      {loading && showSearch && <p className="muted" style={{ padding: '16px 0' }}>Cargando…</p>}

      {!loading && tab === 'ahorro' && (
        baratas.length === 0
          ? <p className="muted eq-empty">{q ? 'Ningún producto coincide con la búsqueda.' : 'Sin alternativas más baratas por ahora. Aparecerán cuando tengas dos equivalentes en stock con distinto precio.'}</p>
          : <div className="eq-tablewrap">
              <table className="eq-table">
                <thead><tr>
                  <th>Producto</th><th className="r">Precio</th>
                  <th>Alternativa equivalente</th><th className="r">Precio alt.</th><th className="r">Ahorro</th>
                </tr></thead>
                <tbody>
                  {baratas.map((x, i) => (
                    <tr key={i}>
                      <td><div className="nm">{x.producto}</div><div className="sub">{x.principio}</div></td>
                      <td className="r mono">{money(x.precio)}</td>
                      <td className="pos">{x.alternativa}</td>
                      <td className="r mono">{money(x.precio_alt)}</td>
                      <td className="r"><span className="save">{money(x.ahorro)}{x.ahorro_pct != null && <em> −{x.ahorro_pct}%</em>}</span></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
      )}

      {!loading && tab === 'quiebre' && (
        quiebres.length === 0
          ? <p className="muted eq-empty">{q ? 'Ningún producto coincide con la búsqueda.' : 'No hay quiebres con sustituto disponible. 🎉'}</p>
          : <div className="eq-tablewrap">
              <table className="eq-table">
                <thead><tr>
                  <th>Producto sin stock</th><th>Sustituto disponible</th><th className="r">Precio</th><th className="r">Stock</th>
                </tr></thead>
                <tbody>
                  {quiebres.map((x, i) => (
                    <tr key={i}>
                      <td><div className="nm">{x.producto}</div><div className="sub">{x.principio}</div></td>
                      <td className="acc">{x.sustituto}</td>
                      <td className="r mono">{money(x.precio_sust)}</td>
                      <td className="r"><span className="stock">{x.stock_sust}</span></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
      )}

      {showSearch && (
        <div className="eq-note">
          Criterio: dos productos son equivalentes si comparten <b>principio activo</b>, <b>concentración</b> y
          <b> forma farmacéutica</b>. El principio activo se toma del código DIGEMID y, si no tiene, de tu campo de
          principio activo. Nunca se sugiere otra concentración ni otro principio: la decisión final es del químico farmacéutico.
        </div>
      )}
    </section>
  );
}

const VIEW_CSS = `
.eq-view .eq-head { display: flex; justify-content: space-between; align-items: flex-start; flex-wrap: wrap; gap: 12px; }
.eq-view .eq-head h2 { margin: 0; }
.eq-view .eq-head p.muted { margin: 3px 0 0; font-size: 12.5px; max-width: 640px; }
.eq-view .eq-metrics { margin: 14px 0 4px; }
.eq-view .eq-warn { font-size: 11.5px; color: var(--warning); margin: 8px 0 0; }
.eq-view .eq-tabs { display: flex; gap: 7px; flex-wrap: wrap; align-items: center; margin: 14px 0 14px; }
.eq-view .eq-tab { display: inline-flex; align-items: center; gap: 6px; border: 1px solid var(--line); border-radius: 999px; padding: 6px 14px; cursor: pointer; font-size: 12.5px; font-weight: 600; background: transparent; color: var(--text); transition: all .15s; }
.eq-view .eq-tab:hover { border-color: var(--primary); }
.eq-view .eq-tab.on { background: var(--primary); color: #fff; border-color: var(--primary); box-shadow: 0 2px 8px color-mix(in srgb, var(--primary) 30%, transparent); }
.eq-view .eq-search { display: flex; align-items: center; gap: 6px; margin-left: auto; min-width: 220px; border: 1px solid var(--line); border-radius: 10px; padding: 5px 10px; background: var(--bg); }
.eq-view .eq-search input { border: 0; outline: 0; background: transparent; color: var(--text); font-size: 12.5px; width: 100%; }
.eq-view .eq-search button { border: 0; background: transparent; cursor: pointer; font-size: 15px; color: var(--muted, #888); line-height: 1; }
.eq-view .eq-empty { padding: 22px 0; }
.eq-view .eq-tablewrap { overflow-x: auto; border: 1px solid var(--line); border-radius: 12px; }
.eq-view .eq-table { width: 100%; border-collapse: collapse; font-size: 12.5px; }
.eq-view .eq-table thead th { text-align: left; font-size: 11px; text-transform: uppercase; letter-spacing: .03em; color: var(--muted, #888); padding: 9px 12px; border-bottom: 1px solid var(--line); white-space: nowrap; }
.eq-view .eq-table th.r, .eq-view .eq-table td.r { text-align: right; }
.eq-view .eq-table td { padding: 9px 12px; border-bottom: 1px solid color-mix(in srgb, var(--line) 55%, transparent); }
.eq-view .eq-table tbody tr:last-child td { border-bottom: 0; }
.eq-view .eq-table tbody tr:nth-child(even) { background: color-mix(in srgb, var(--line) 16%, transparent); }
.eq-view .eq-table tbody tr:hover { background: color-mix(in srgb, var(--primary) 8%, transparent); }
.eq-view .eq-table .nm { font-weight: 600; }
.eq-view .eq-table .sub { font-size: 10.5px; color: var(--muted, #888); margin-top: 1px; }
.eq-view .eq-table .mono { font-variant-numeric: tabular-nums; }
.eq-view .eq-table .pos { color: var(--success); font-weight: 600; }
.eq-view .eq-table .acc { color: var(--primary); font-weight: 600; }
.eq-view .eq-table .save { display: inline-block; font-weight: 700; color: var(--success); background: color-mix(in srgb, var(--success) 12%, transparent); padding: 2px 8px; border-radius: 999px; font-variant-numeric: tabular-nums; }
.eq-view .eq-table .save em { font-style: normal; font-weight: 500; opacity: .75; margin-left: 3px; }
.eq-view .eq-table .stock { font-variant-numeric: tabular-nums; font-weight: 600; }
.eq-view .eq-note { margin-top: 16px; padding: 11px 13px; border: 1px solid var(--line); border-radius: 10px; background: color-mix(in srgb, var(--line) 20%, transparent); font-size: 11.5px; color: var(--muted, #888); line-height: 1.5; }
`;
