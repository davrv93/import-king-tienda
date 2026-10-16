import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Button, money } from '../core/shared.jsx';
import { Metric, MetricRow, num } from '../components/microapps/kit.jsx';
import { fetchCuration, aiCuration, applyCuration } from '../services/equivalenciasService.js';

// Panel "Curar datos" de la app Equivalencias. Propone concentración/forma
// (del nombre) + enlace DIGEMID; el QF revisa/edita y aplica al maestro.
const FILTERS = [
  { id: 'incompletos', label: 'Sin concentración/forma', icon: '⚠️' },
  { id: 'codigo_basura', label: 'Código DIGEMID inválido', icon: '🚫' },
  { id: 'todos', label: 'Todos', icon: '📋' },
];

const CONF = {
  alta: { label: 'Alta', tone: 'var(--success)', bg: 'color-mix(in srgb, var(--success) 14%, transparent)' },
  media: { label: 'Media', tone: 'var(--warning)', bg: 'color-mix(in srgb, var(--warning) 14%, transparent)' },
  baja: { label: 'Baja', tone: 'var(--danger)', bg: 'color-mix(in srgb, var(--danger) 14%, transparent)' },
};

const ORIGEN = {
  nombre: { label: 'del nombre', tone: 'var(--primary)' },
  digemid: { label: 'DIGEMID', tone: 'var(--success)' },
  actual: { label: 'ya estaba', tone: 'var(--muted, #888)' },
};

export function CuracionPanel({ toast }) {
  const [loading, setLoading] = useState(true);
  const [aiBusy, setAiBusy] = useState(false);
  const [applying, setApplying] = useState(false);
  const [data, setData] = useState(null);
  const [filter, setFilter] = useState('incompletos');
  const [q, setQ] = useState('');
  const [confFilter, setConfFilter] = useState('all'); // all|alta|media|baja
  const [page, setPage] = useState(1);
  const [per, setPer] = useState(25);
  const [rows, setRows] = useState([]);
  const [sel, setSel] = useState({});
  const [aiOn, setAiOn] = useState(false);
  const debounce = useRef(null);

  const load = useCallback(async (p, f, query, conf, pv) => {
    setLoading(true);
    try {
      const r = await fetchCuration({ page: p, per: pv, filter: f, q: query, confianza: conf });
      setData(r);
      setAiOn(!!r.ai_disponible);
      setRows((r.items || []).map((it) => ({
        id: it.id, name: it.name, actual: it.actual, confianza: it.confianza,
        candidatos: it.digemid_candidatos || [], origen: it.origen || {},
        concentracion: it.propuesta.concentracion || '',
        forma: it.propuesta.forma || '',
        principio: it.propuesta.principio || '',
        digemid_code: it.propuesta.digemid_code || '',
      })));
      const s = {};
      (r.items || []).forEach((it) => { if (it.confianza === 'alta') s[it.id] = true; });
      setSel(s);
    } catch (e) {
      toast(e.message || 'No se pudo cargar la curación.', 'warning');
    } finally {
      setLoading(false);
    }
  }, [toast]);

  useEffect(() => { load(1, filter, q, confFilter, per); /* eslint-disable-next-line */ }, []);

  const changeFilter = (f) => { setFilter(f); setPage(1); load(1, f, q, confFilter, per); };
  const changeConf = (c) => { setConfFilter(c); setPage(1); load(1, filter, q, c, per); };
  const changePer = (n) => { setPer(n); setPage(1); load(1, filter, q, confFilter, n); };
  const onSearch = (val) => {
    setQ(val);
    if (debounce.current) clearTimeout(debounce.current);
    debounce.current = setTimeout(() => { setPage(1); load(1, filter, val, confFilter, per); }, 350);
  };

  const setField = (id, field, value) => setRows((prev) => prev.map((r) => (r.id === id ? { ...r, [field]: value } : r)));
  const toggle = (id) => setSel((prev) => ({ ...prev, [id]: !prev[id] }));

  // El servidor ya filtró por confianza; estas filas son las de la página.
  const visible = rows;
  const visibleIds = visible.map((r) => r.id);
  const selectedIds = visible.filter((r) => sel[r.id]).map((r) => r.id);
  const allVisibleSelected = visibleIds.length > 0 && visibleIds.every((id) => sel[id]);
  const toggleAllVisible = () => {
    const next = { ...sel };
    const target = !allVisibleSelected;
    visibleIds.forEach((id) => { next[id] = target; });
    setSel(next);
  };

  const runAi = async () => {
    const ids = selectedIds.length ? selectedIds : visibleIds;
    if (!ids.length) return;
    setAiBusy(true);
    try {
      const r = await aiCuration(ids.slice(0, 25));
      const byId = {};
      (r.items || []).forEach((s) => { byId[s.product_id] = s; });
      setRows((prev) => prev.map((row) => {
        const s = byId[row.id];
        if (!s) return row;
        return {
          ...row,
          concentracion: s.concentracion || row.concentracion,
          forma: s.forma || row.forma,
          principio: s.principio || row.principio,
          digemid_code: s.digemid_code || row.digemid_code,
          aiTouched: true,
        };
      }));
      toast(`IA sugirió ${r.items?.length || 0} productos. Revisa y aplica.`, 'success');
    } catch (e) {
      toast(e.message || 'La IA no respondió.', 'warning');
    } finally { setAiBusy(false); }
  };

  const apply = async () => {
    const items = visible.filter((r) => sel[r.id]).map((r) => ({
      product_id: r.id, concentration: r.concentracion, pharmaceutical_form: r.forma,
      chemical_compound: r.principio, digemid_code: r.digemid_code,
    }));
    if (!items.length) { toast('Selecciona al menos un producto.', 'info'); return; }
    if (!window.confirm(`Se aplicarán cambios a ${items.length} producto(s) del maestro. ¿Continuar?`)) return;
    setApplying(true);
    try {
      const r = await applyCuration(items);
      toast(r.message || 'Cambios aplicados.', 'success');
      await load(page, filter, q, confFilter, per);
    } catch (e) {
      toast(e.message || 'No se pudo aplicar.', 'warning');
    } finally { setApplying(false); }
  };

  const st = data?.stats || {};
  const cur = Math.max(0, (st.total || 0) - Math.max(st.sin_concent || 0, st.sin_forma || 0));
  const pct = st.total ? Math.round((cur / st.total) * 100) : 0;

  return (
    <div className="eq-cur">
      <style>{CURATION_CSS}</style>

      <MetricRow>
        <Metric label="Productos" value={num(st.total)} />
        <Metric label="Sin concentración" value={num(st.sin_concent)} tone="var(--warning)" />
        <Metric label="Sin forma" value={num(st.sin_forma)} tone="var(--warning)" />
        <Metric label="Código inválido" value={num(st.codigo_basura)} tone="var(--danger)" />
      </MetricRow>

      <div className="eq-cur-progress">
        <div className="eq-cur-progress-bar"><span style={{ width: `${pct}%` }} /></div>
        <span className="eq-cur-progress-label">{pct}% con datos completos · curar concentración y forma habilita las equivalencias</span>
      </div>

      {/* Barra de herramientas: búsqueda + filtros + acciones */}
      <div className="eq-cur-toolbar">
        <div className="eq-cur-search">
          <span>🔎</span>
          <input value={q} onChange={(e) => onSearch(e.target.value)} placeholder="Buscar producto o principio activo…" />
          {q && <button onClick={() => { setQ(''); setPage(1); load(1, filter, '', confFilter, per); }} aria-label="Limpiar">×</button>}
        </div>
        <div className="eq-cur-actions">
          {aiOn && <Button size="sm" onClick={runAi} disabled={aiBusy || loading}>{aiBusy ? '🤖 Pensando…' : '🤖 Sugerir con IA'}</Button>}
          <Button size="sm" variant="primary" onClick={apply} disabled={applying || loading || selectedIds.length === 0}>
            {applying ? 'Aplicando…' : `✓ Aplicar (${selectedIds.length})`}
          </Button>
        </div>
      </div>

      <div className="eq-cur-filters">
        {FILTERS.map((f) => (
          <button key={f.id} className={`eq-chip${filter === f.id ? ' on' : ''}`} onClick={() => changeFilter(f.id)}>
            <span>{f.icon}</span>{f.label}
          </button>
        ))}
        <span className="eq-cur-sep" />
        <span className="eq-cur-conf-label">Confianza:</span>
        {['all', 'alta', 'media', 'baja'].map((c) => {
          const bd = data?.conf_breakdown;
          const n = c === 'all' ? (bd ? bd.alta + bd.media + bd.baja : null) : bd?.[c];
          return (
            <button key={c} className={`eq-chip sm${confFilter === c ? ' on' : ''}`} onClick={() => changeConf(c)}>
              {c === 'all' ? 'Todas' : CONF[c].label}{n != null && <em className="eq-count"> {num(n)}</em>}
            </button>
          );
        })}
        <span className="eq-cur-perpage">
          <span className="eq-cur-conf-label">Por página:</span>
          {[25, 50, 100].map((n) => (
            <button key={n} className={`eq-chip sm${per === n ? ' on' : ''}`} onClick={() => changePer(n)}>{n}</button>
          ))}
        </span>
      </div>

      {loading ? <p className="muted" style={{ padding: '20px 0' }}>Cargando…</p> : visible.length === 0 ? (
        <p className="muted" style={{ padding: '20px 0' }}>
          {q ? `Sin resultados para “${q}”` : 'No hay productos'}
          {confFilter !== 'all' ? ` con confianza ${CONF[confFilter].label.toLowerCase()}` : ''} para este filtro.
        </p>
      ) : (
        <div className="eq-cur-tablewrap">
          <table className="eq-cur-table">
            <thead><tr>
              <th className="c-check"><input type="checkbox" checked={allVisibleSelected} onChange={toggleAllVisible} title="Seleccionar visibles" /></th>
              <th>Producto</th>
              <th>Concentración</th>
              <th>Forma</th>
              <th>Principio activo</th>
              <th>Cód. DIGEMID</th>
              <th className="c-conf">Confianza</th>
            </tr></thead>
            <tbody>
              {visible.map((r) => {
                const conf = CONF[r.confianza] || CONF.baja;
                return (
                  <tr key={r.id} className={`${sel[r.id] ? 'sel' : ''}${r.aiTouched ? ' ai' : ''}`}>
                    <td className="c-check"><input type="checkbox" checked={!!sel[r.id]} onChange={() => toggle(r.id)} /></td>
                    <td className="c-name">
                      <div className="nm">{r.name}</div>
                      {r.actual.codigo_basura && <div className="warn-tag">código actual inválido: “{r.actual.digemid_code}”</div>}
                    </td>
                    <td>
                      <input className="eq-inp" value={r.concentracion} onChange={(e) => setField(r.id, 'concentracion', e.target.value)} placeholder="—" />
                      {origenChip(r.origen.concentracion)}
                    </td>
                    <td>
                      <input className="eq-inp" value={r.forma} onChange={(e) => setField(r.id, 'forma', e.target.value)} placeholder="—" />
                      {origenChip(r.origen.forma)}
                    </td>
                    <td><input className="eq-inp wide" value={r.principio} onChange={(e) => setField(r.id, 'principio', e.target.value)} placeholder="—" /></td>
                    <td><input className="eq-inp code" value={r.digemid_code} onChange={(e) => setField(r.id, 'digemid_code', e.target.value)} placeholder="—" /></td>
                    <td className="c-conf"><span className="conf-badge" style={{ color: conf.tone, background: conf.bg }}>{conf.label}</span></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {data && (
        <div className="eq-cur-foot">
          <Button size="sm" onClick={() => { const p = Math.max(1, page - 1); setPage(p); load(p, filter, q, confFilter, per); }} disabled={page <= 1 || loading}>← Anterior</Button>
          <span className="muted">
            Página {page} de {Math.max(1, Math.ceil((data.total || 0) / per))} · {num(data.total)} {confFilter !== 'all' ? `de confianza ${CONF[confFilter].label.toLowerCase()}` : 'por curar'} en total
          </span>
          <Button size="sm" onClick={() => { const p = page + 1; setPage(p); load(p, filter, q, confFilter, per); }} disabled={!data.has_more || loading}>Siguiente →</Button>
        </div>
      )}

      <div className="eq-cur-note">
        La propuesta se arma con el algoritmo (dosis y forma del nombre + candidato DIGEMID por nombre comercial y
        principio). <b>“Sugerir con IA”</b> usa Gemini solo para elegir entre candidatos reales de DIGEMID — nunca inventa
        un código ni una concentración. Los verdes preseleccionados son de <b>confianza alta</b>. Edita lo que quieras y
        aplica solo lo seleccionado.
      </div>
    </div>
  );
}

function origenChip(origen) {
  const o = ORIGEN[origen];
  if (!o) return null;
  return <span className="origen-chip" style={{ color: o.tone, borderColor: o.tone }}>{o.label}</span>;
}

const CURATION_CSS = `
.eq-cur-progress { margin: 12px 0 4px; }
.eq-cur-progress-bar { height: 8px; border-radius: 999px; background: var(--line); overflow: hidden; }
.eq-cur-progress-bar span { display: block; height: 100%; background: linear-gradient(90deg, var(--success), color-mix(in srgb, var(--success) 60%, var(--primary))); transition: width .4s ease; }
.eq-cur-progress-label { font-size: 11px; color: var(--muted, #888); }
.eq-cur-toolbar { display: flex; gap: 10px; flex-wrap: wrap; align-items: center; margin: 14px 0 10px; }
.eq-cur-search { display: flex; align-items: center; gap: 6px; flex: 1; min-width: 220px; border: 1px solid var(--line); border-radius: 10px; padding: 6px 10px; background: var(--bg); }
.eq-cur-search input { flex: 1; border: 0; outline: 0; background: transparent; color: var(--text); font-size: 13px; }
.eq-cur-search button { border: 0; background: transparent; cursor: pointer; font-size: 16px; color: var(--muted, #888); line-height: 1; }
.eq-cur-actions { display: flex; gap: 8px; }
.eq-cur-filters { display: flex; gap: 6px; flex-wrap: wrap; align-items: center; margin-bottom: 12px; }
.eq-chip { display: inline-flex; align-items: center; gap: 5px; border: 1px solid var(--line); border-radius: 999px; padding: 5px 12px; cursor: pointer; font-size: 12px; font-weight: 600; background: transparent; color: var(--text); transition: all .15s; }
.eq-chip.sm { padding: 4px 10px; font-size: 11.5px; }
.eq-chip:hover { border-color: var(--primary); }
.eq-chip.on { background: var(--primary); color: #fff; border-color: var(--primary); }
.eq-chip .eq-count { font-style: normal; opacity: .6; font-weight: 700; }
.eq-chip.on .eq-count { opacity: .85; }
.eq-cur-sep { width: 1px; height: 18px; background: var(--line); margin: 0 4px; }
.eq-cur-conf-label { font-size: 11.5px; color: var(--muted, #888); }
.eq-cur-perpage { display: inline-flex; align-items: center; gap: 5px; margin-left: auto; }
.eq-cur-tablewrap { overflow-x: auto; border: 1px solid var(--line); border-radius: 12px; }
.eq-cur-table { width: 100%; border-collapse: collapse; font-size: 12.5px; }
.eq-cur-table thead th { position: sticky; top: 0; z-index: 1; background: var(--panel, var(--bg)); text-align: left; font-size: 11px; text-transform: uppercase; letter-spacing: .03em; color: var(--muted, #888); padding: 9px 10px; border-bottom: 1px solid var(--line); white-space: nowrap; }
.eq-cur-table td { padding: 7px 10px; border-bottom: 1px solid color-mix(in srgb, var(--line) 55%, transparent); vertical-align: top; }
.eq-cur-table tbody tr:nth-child(even) { background: color-mix(in srgb, var(--line) 18%, transparent); }
.eq-cur-table tbody tr:hover { background: color-mix(in srgb, var(--primary) 8%, transparent); }
.eq-cur-table tbody tr.sel { background: color-mix(in srgb, var(--primary) 12%, transparent); }
.eq-cur-table tbody tr.ai td.c-name .nm::after { content: ' 🤖'; }
.eq-cur-table .c-check { width: 34px; text-align: center; }
.eq-cur-table .c-name { max-width: 230px; }
.eq-cur-table .c-name .nm { font-weight: 600; line-height: 1.25; }
.eq-cur-table .warn-tag { font-size: 10px; color: var(--danger); margin-top: 2px; }
.eq-cur-table .c-conf { text-align: center; }
.conf-badge { font-size: 10.5px; font-weight: 700; padding: 2px 9px; border-radius: 999px; white-space: nowrap; }
.eq-inp { width: 100%; min-width: 84px; box-sizing: border-box; font-size: 12px; padding: 4px 7px; border: 1px solid var(--line); border-radius: 7px; background: var(--bg); color: var(--text); transition: border-color .15s; }
.eq-inp:focus { outline: 0; border-color: var(--primary); }
.eq-inp.wide { min-width: 150px; }
.eq-inp.code { width: 78px; min-width: 78px; }
.origen-chip { display: inline-block; margin-top: 3px; font-size: 9.5px; font-weight: 600; padding: 1px 6px; border: 1px solid; border-radius: 999px; opacity: .8; }
.eq-cur-foot { display: flex; align-items: center; gap: 12px; justify-content: center; margin-top: 14px; flex-wrap: wrap; }
.eq-cur-foot .muted { font-size: 12px; }
.eq-cur-note { margin-top: 14px; padding: 11px 13px; border: 1px solid var(--line); border-radius: 10px; background: color-mix(in srgb, var(--line) 20%, transparent); font-size: 11.5px; color: var(--muted, #888); line-height: 1.5; }
`;
