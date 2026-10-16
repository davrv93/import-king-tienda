import React, { useCallback, useEffect, useState } from 'react';
import { Button, useToast } from '../core/shared.jsx';
import { NotInstalled, CARD, num, isGate } from '../components/microapps/kit.jsx';
import { fetchRecords, fetchOverview, syncRenipress } from '../services/geoMarketGoogleService.js';
import { fetchMorbilidadEdad, fetchMorbilidadDistritos } from '../services/morbilidadService.js';

// ══════════════════════════════════════════════════════════════════════════
// Datos Oficiales — data pública que el complemento sincroniza a la BD de la
// compañía (tabla geomarket_records). Rediseño por SECCIONES para no mezclar
// datasets heterogéneos: Seguridad PNP (tu zona 1 km + por distrito con su
// desglose), IPRESS oficiales RENIPRESS, y Epidemiología MINSA.
// ══════════════════════════════════════════════════════════════════════════

const inp = { padding: '7px 9px', borderRadius: 8, border: '1px solid var(--line-strong)', fontSize: 12.5, background: 'var(--panel)' };
const cap = (s) => (s || '').toLowerCase().replace(/(^|\s)\S/g, (c) => c.toUpperCase());

/** Barras horizontales de un objeto {label: valor}. */
function Bars({ obj, tone = 'var(--danger)' }) {
  const entries = Object.entries(obj || {}).sort((a, b) => b[1] - a[1]);
  if (!entries.length) return <span className="muted" style={{ fontSize: 11 }}>sin desglose</span>;
  const max = Math.max(1, ...entries.map(([, v]) => v));
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
      {entries.map(([k, v]) => (
        <div key={k} style={{ display: 'grid', gridTemplateColumns: '1fr auto', gap: 8, alignItems: 'center' }}>
          <div style={{ minWidth: 0 }}>
            <div style={{ fontSize: 10.5, marginBottom: 2 }}>{cap(k)}</div>
            <div style={{ background: 'var(--line)', borderRadius: 4, height: 6, overflow: 'hidden' }}>
              <div style={{ width: `${Math.round(v / max * 100)}%`, height: '100%', background: tone }} />
            </div>
          </div>
          <span style={{ fontSize: 11, fontWeight: 700, fontVariantNumeric: 'tabular-nums' }}>{num(v)}</span>
        </div>
      ))}
    </div>
  );
}

function EmptyState({ icon, title, note }) {
  return (
    <div style={{ ...CARD, textAlign: 'center', padding: '22px 14px' }}>
      <div style={{ fontSize: 34 }}>{icon}</div>
      <div style={{ fontSize: 14, fontWeight: 700, marginTop: 6 }}>{title}</div>
      <p className="muted" style={{ fontSize: 12, margin: '5px auto 0', maxWidth: 440, lineHeight: 1.55 }}>{note}</p>
    </div>
  );
}

// ── Sección Seguridad: tu zona (1 km) + por distrito (Lima) ──────────────────
function SafetySection({ toast }) {
  const [point, setPoint] = useState(null);
  const [dist, setDist] = useState(null);
  const [q, setQ] = useState('');
  const [qInput, setQInput] = useState('');
  const [page, setPage] = useState(1);
  const [expanded, setExpanded] = useState({});
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [p, d] = await Promise.all([
        fetchRecords({ dataset: 'crime_point', per_page: 3 }),
        fetchRecords({ dataset: 'crime_district', per_page: 15, page, q, sort: 'metric', dir: 'desc' }),
      ]);
      setPoint(p?.data?.[0] || null); setDist(d);
    } catch (e) { toast?.(e.message, 'warning'); } finally { setLoading(false); }
  }, [page, q, toast]);
  useEffect(() => { load(); }, [load]);

  if (loading && !dist) return <p className="muted">Cargando seguridad…</p>;
  const rows = dist?.data || [];
  const lastPage = dist?.last_page || 1;
  const hasAny = point || rows.length;
  if (!hasAny) {
    return <EmptyState icon="🛡️" title="Aún sin denuncias sincronizadas"
      note="Toca «🛰️ Sincronizar» (con el complemento instalado) para traer las denuncias del Mapa del Delito PNP: tu zona a 1 km y el conteo de todos los distritos de Lima." />;
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      {point && (
        <div style={{ ...CARD, borderLeft: '4px solid var(--danger)' }}>
          <div style={{ display: 'flex', gap: 8, alignItems: 'baseline', flexWrap: 'wrap' }}>
            <strong style={{ fontSize: 13.5 }}>📍 Tu zona (radio 1 km)</strong>
            <span style={{ fontSize: 24, fontWeight: 850, color: 'var(--danger)' }}>{num(point.metric)}</span>
            <span className="muted" style={{ fontSize: 12 }}>denuncias PNP georreferenciadas</span>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 16, marginTop: 10 }}>
            <div>
              <div style={{ fontSize: 10.5, fontWeight: 800, color: 'var(--muted)', marginBottom: 4 }}>POR TIPO (MATERIA)</div>
              <Bars obj={point.meta?.por_materia} tone="var(--danger)" />
            </div>
            <div>
              <div style={{ fontSize: 10.5, fontWeight: 800, color: 'var(--muted)', marginBottom: 4 }}>POR TURNO / HORARIO</div>
              <Bars obj={point.meta?.por_turno} tone="var(--info)" />
            </div>
          </div>
          <p className="muted" style={{ fontSize: 10.5, margin: '8px 0 0' }}>
            ✓ Dato del punto exacto de tu botica, capturado a ≤600 m de tu ubicación actual{point.synced_at ? ` el ${String(point.synced_at).slice(0, 10)}` : ''}. Si cambiaste de ubicación y aquí no ves nada, re-sincroniza para traer el de tu nuevo punto. Es distinto del total del distrito de abajo — no es duplicado.
          </p>
        </div>
      )}

      <div style={CARD}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8, marginBottom: 8 }}>
          <strong style={{ fontSize: 13.5 }}>🗺️ Denuncias por distrito de Lima</strong>
          <div style={{ display: 'flex', gap: 6 }}>
            <input value={qInput} onChange={(e) => setQInput(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && (setPage(1), setQ(qInput))}
              placeholder="Buscar distrito…" style={{ ...inp, width: 150 }} />
            <Button size="sm" onClick={() => { setPage(1); setQ(qInput); }}>🔎</Button>
          </div>
        </div>
        <p className="muted" style={{ fontSize: 11, margin: '0 0 8px' }}>Conteo alrededor del centro de cada distrito (radio 2 km). Toca ▸ para ver el desglose por tipo y turno.</p>
        <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12.5, minWidth: 520 }}>
            <thead>
              <tr style={{ borderBottom: '2px solid var(--line)', textAlign: 'left' }}>
                <th style={{ padding: '6px 8px', width: 28 }}></th>
                <th style={{ padding: '6px 8px' }}>Distrito</th>
                <th style={{ padding: '6px 8px', textAlign: 'right' }}>Denuncias</th>
                <th style={{ padding: '6px 8px' }}>Tipo predominante</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const mat = r.meta?.por_materia || {};
                const tur = r.meta?.por_turno || {};
                const hasDetail = Object.keys(mat).length || Object.keys(tur).length;
                const topMat = Object.entries(mat).sort((a, b) => b[1] - a[1])[0];
                const open = !!expanded[r.id];
                return (
                  <React.Fragment key={r.id}>
                    <tr style={{ borderBottom: hasDetail && open ? 'none' : '1px solid var(--line)' }}>
                      <td style={{ padding: '6px 8px' }}>
                        {hasDetail ? <button onClick={() => setExpanded((e) => ({ ...e, [r.id]: !e[r.id] }))}
                          style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--primary)', fontWeight: 800 }}>{open ? '▾' : '▸'}</button> : null}
                      </td>
                      <td style={{ padding: '6px 8px', fontWeight: 600 }}>{r.distrito || r.name}</td>
                      <td style={{ padding: '6px 8px', textAlign: 'right', fontWeight: 800, fontVariantNumeric: 'tabular-nums' }}>{num(r.metric)}</td>
                      <td style={{ padding: '6px 8px', color: 'var(--muted)' }}>{topMat ? `${cap(topMat[0])} (${num(topMat[1])})` : '—'}</td>
                    </tr>
                    {hasDetail && open && (
                      <tr style={{ borderBottom: '1px solid var(--line)' }}>
                        <td />
                        <td colSpan={3} style={{ padding: '2px 8px 12px', background: 'var(--panel-2)' }}>
                          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 16, paddingTop: 6 }}>
                            <div><div style={{ fontSize: 10, fontWeight: 800, color: 'var(--muted)', marginBottom: 4 }}>POR TIPO</div><Bars obj={mat} tone="var(--warning)" /></div>
                            <div><div style={{ fontSize: 10, fontWeight: 800, color: 'var(--muted)', marginBottom: 4 }}>POR TURNO</div><Bars obj={tur} tone="var(--info)" /></div>
                          </div>
                        </td>
                      </tr>
                    )}
                  </React.Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
        {rows.length > 0 && Object.keys(rows[0].meta?.por_materia || {}).length === 0 && (
          <p className="muted" style={{ fontSize: 10.5, margin: '8px 0 0' }}>ℹ️ Estos distritos se sincronizaron sin desglose (versión anterior del complemento). Actualiza a v2.1.2+ y re-sincroniza para ver el detalle por tipo/turno.</p>
        )}
        <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', gap: 10, marginTop: 10 }}>
          <Button size="sm" disabled={page <= 1 || loading} onClick={() => setPage((p) => Math.max(1, p - 1))}>← Anterior</Button>
          <span style={{ fontSize: 12.5, fontWeight: 600 }}>{dist?.page || 1} / {lastPage}</span>
          <Button size="sm" disabled={page >= lastPage || loading} onClick={() => setPage((p) => Math.min(lastPage, p + 1))}>Siguiente →</Button>
        </div>
      </div>
    </div>
  );
}

// ── Sección IPRESS oficiales (RENIPRESS) ─────────────────────────────────────
function IpressSection({ toast }) {
  const [res, setRes] = useState(null);
  const [q, setQ] = useState('');
  const [qInput, setQInput] = useState('');
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const load = useCallback(async () => {
    setLoading(true);
    try { setRes(await fetchRecords({ dataset: 'ipress', per_page: 20, page, q, sort: 'distance', dir: 'asc' })); }
    catch (e) { toast?.(e.message, 'warning'); } finally { setLoading(false); }
  }, [page, q, toast]);
  useEffect(() => { load(); }, [load]);

  if (loading && !res) return <p className="muted">Cargando IPRESS…</p>;
  const rows = res?.data || [];
  if (!rows.length && !q) {
    return <EmptyState icon="🏥" title="Aún sin IPRESS oficiales"
      note="Toca «🛰️ Sincronizar»: se lee el registro oficial RENIPRESS (SUSALUD), se toman las IPRESS de tu distrito y se georreferencia cada dirección con Google Maps (longitud/latitud). Esta fuente ya no necesita el complemento del navegador." />;
  }
  const lastPage = res?.last_page || 1;
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div style={{ display: 'flex', gap: 6, justifyContent: 'flex-end' }}>
        <input value={qInput} onChange={(e) => setQInput(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && (setPage(1), setQ(qInput))}
          placeholder="Buscar establecimiento / categoría…" style={{ ...inp, flex: '1 1 220px' }} />
        <Button size="sm" onClick={() => { setPage(1); setQ(qInput); }}>🔎 Filtrar</Button>
      </div>
      <div style={{ display: 'grid', gap: 10, gridTemplateColumns: 'repeat(auto-fill, minmax(250px, 1fr))' }}>
        {rows.map((r) => (
          <div key={r.id} style={{ ...CARD, padding: 12 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 6, alignItems: 'flex-start' }}>
              <strong style={{ fontSize: 12.5 }}>{r.name}</strong>
              {/activo/i.test(r.estado || '') ? <span style={{ fontSize: 9, fontWeight: 800, color: '#fff', background: 'var(--success)', borderRadius: 999, padding: '1px 7px' }}>ACTIVO</span> : (r.estado ? <span style={{ fontSize: 9, fontWeight: 700, color: 'var(--muted)', border: '1px solid var(--line)', borderRadius: 999, padding: '1px 7px' }}>{r.estado}</span> : null)}
            </div>
            <div className="muted" style={{ fontSize: 11, marginTop: 3 }}>{[r.category, r.kind].filter(Boolean).join(' · ') || '—'}</div>
            <div className="muted" style={{ fontSize: 11, marginTop: 2 }}>📏 {r.distance != null ? `${num(r.distance)} m` : '—'}{r.distrito ? ` · ${r.distrito}` : ''}</div>
            {r.address ? <div className="muted" style={{ fontSize: 10.5, marginTop: 2 }}>{r.address}</div> : null}
            <div style={{ display: 'flex', gap: 10, marginTop: 6 }}>
              {r.phone ? <span style={{ fontSize: 10.5 }}>📞 {r.phone}</span> : null}
              {r.maps_url ? <a href={r.maps_url} target="_blank" rel="noreferrer" style={{ fontSize: 11, color: 'var(--primary)', fontWeight: 600 }}>mapa ↗</a> : null}
            </div>
          </div>
        ))}
        {!rows.length && <p className="muted" style={{ fontSize: 12 }}>Sin resultados para «{q}».</p>}
      </div>
      <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', gap: 10 }}>
        <Button size="sm" disabled={page <= 1 || loading} onClick={() => setPage((p) => Math.max(1, p - 1))}>← Anterior</Button>
        <span style={{ fontSize: 12.5, fontWeight: 600 }}>{res?.page || 1} / {lastPage}</span>
        <Button size="sm" disabled={page >= lastPage || loading} onClick={() => setPage((p) => Math.min(lastPage, p + 1))}>Siguiente →</Button>
      </div>
    </div>
  );
}

// ── Loading del sync RENIPRESS (registro local + geocoder Google) ────────────
function IpressSyncingCard() {
  return (
    <div role="status" aria-busy="true" style={{ ...CARD, textAlign: 'center', padding: '30px 16px', borderLeft: '4px solid var(--primary)' }}>
      <span style={{ display: 'inline-block', width: 30, height: 30, borderRadius: '50%', border: '3px solid var(--line)', borderTopColor: 'var(--primary)', animation: 'ofsync 0.8s linear infinite' }} />
      <div style={{ fontSize: 14.5, fontWeight: 800, marginTop: 12 }}>🛰️ Sincronizando registro RENIPRESS (SUSALUD)…</div>
      <p className="muted" style={{ fontSize: 12, margin: '6px auto 0', maxWidth: 460, lineHeight: 1.55 }}>
        Leyendo el registro oficial, cruzando las IPRESS de tu distrito y georreferenciando cada dirección con Google Maps (longitud/latitud).
      </p>
      <style>{'@keyframes ofsync { to { transform: rotate(360deg); } }'}</style>
    </div>
  );
}

// ── Sección Epidemiología (MINSA) ────────────────────────────────────────────
function EpidemioSection({ toast }) {
  const [res, setRes] = useState(null);
  const [loading, setLoading] = useState(true);
  useEffect(() => { (async () => {
    setLoading(true);
    try { setRes(await fetchRecords({ dataset: 'epidemio', per_page: 50, sort: 'metric', dir: 'desc' })); }
    catch (e) { toast?.(e.message, 'warning'); } finally { setLoading(false); }
  })(); }, []);
  if (loading) return <p className="muted">Cargando epidemiología…</p>;
  const rows = res?.data || [];
  if (!rows.length) {
    return <EmptyState icon="🦟" title="Aún sin epidemiología"
      note="Toca «🛰️ Sincronizar». El complemento consulta la vigilancia MINSA (dengue, IRA, EDA) por tu región. Si en consola sale «sin DataStore CKAN activo», la v2.1.2+ intenta descargar el CSV y contar los casos de tu departamento — revisa el log para ver qué recurso usó." />;
  }
  return (
    <div style={{ display: 'grid', gap: 10, gridTemplateColumns: 'repeat(auto-fill, minmax(170px, 1fr))' }}>
      {rows.map((r) => (
        <div key={r.id} style={{ ...CARD, borderLeft: '4px solid var(--info)' }}>
          <div style={{ fontSize: 13, fontWeight: 700 }}>{r.name}</div>
          <div style={{ fontSize: 26, fontWeight: 850, color: 'var(--info)' }}>{num(r.metric)}</div>
          <div className="muted" style={{ fontSize: 11 }}>casos{r.anio ? ` · ${r.anio}` : ''}{r.departamento ? ` · ${r.departamento}` : ''}</div>
        </div>
      ))}
    </div>
  );
}

// ── Sección Morbilidad por edad (REUNIS/HISMINSA) ────────────────────────────
const ETAPA_LBL = { '00-11a': '0-11 años', '12-17a': '12-17 años', '18-29a': '18-29 años', '30-59a': '30-59 años', '60a >': '60+ años' };

function MorbilidadSection({ toast, distritos }) {
  const [res, setRes] = useState(null);
  const [sel, setSel] = useState('');       // "provincia|distrito" elegido ('' = pin de GeoMarket)
  const [q, setQ] = useState('');
  const [qInput, setQInput] = useState('');
  const [expanded, setExpanded] = useState({});
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [prov, dist] = sel ? sel.split('|') : ['', ''];
      setRes(await fetchMorbilidadEdad({ distrito: dist, provincia: prov, q, limit: 60 }));
    } catch (e) { toast?.(e.message, 'warning'); } finally { setLoading(false); }
  }, [sel, q, toast]);
  useEffect(() => { load(); }, [load]);

  if (loading && !res) return <p className="muted">Cargando morbilidad…</p>;

  const selector = (
    <select value={sel} onChange={(e) => { setExpanded({}); setSel(e.target.value); }} style={{ ...inp, maxWidth: 260 }}>
      <option value="">📍 Distrito de tu pin (GeoMarket)</option>
      {(distritos || []).map((d) => (
        <option key={`${d.provincia}|${d.distrito}`} value={`${d.provincia}|${d.distrito}`}>
          {cap(d.distrito)} · {cap(d.provincia)} ({num(d.casos)})
        </option>
      ))}
    </select>
  );

  if (!res?.ok) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div style={{ display: 'flex', gap: 6, justifyContent: 'flex-end' }}>{selector}</div>
        <EmptyState icon="🩺" title={res?.needs_distrito ? 'Elige un distrito' : (res?.message || 'Sin data de morbilidad')}
          note="La morbilidad REUNIS/HISMINSA (casos por enfermedad CIE-10 y etapa de vida) está cargada para los 170 distritos del departamento de Lima. Define tu dirección en GeoMarket para ver tu distrito automáticamente, o elige uno del selector." />
      </div>
    );
  }

  const cats = res.categorias || [];
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div style={{ ...CARD, borderLeft: '4px solid var(--primary)' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
          <div style={{ display: 'flex', gap: 8, alignItems: 'baseline', flexWrap: 'wrap' }}>
            <strong style={{ fontSize: 13.5 }}>🩺 {cap(res.distrito)}{res.provincia && res.provincia !== 'LIMA' ? ` (${cap(res.provincia)})` : ''}</strong>
            <span style={{ fontSize: 24, fontWeight: 850, color: 'var(--primary)' }}>{num(res.total)}</span>
            <span className="muted" style={{ fontSize: 12 }}>casos · {res.anio}</span>
          </div>
          {selector}
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 16, marginTop: 10 }}>
          <div>
            <div style={{ fontSize: 10.5, fontWeight: 800, color: 'var(--muted)', marginBottom: 4 }}>POR ETAPA DE VIDA</div>
            <Bars obj={Object.fromEntries((res.etapas || []).map((e) => [ETAPA_LBL[e.etapa] || e.etapa, e.casos]))} tone="var(--primary)" />
          </div>
          <div>
            <div style={{ fontSize: 10.5, fontWeight: 800, color: 'var(--muted)', marginBottom: 4 }}>TOP DIAGNÓSTICOS</div>
            <Bars obj={Object.fromEntries(cats.slice(0, 5).map((c) => [c.codigo, c.casos]))} tone="var(--warning)" />
          </div>
        </div>
        <p className="muted" style={{ fontSize: 10.5, margin: '8px 0 0' }}>
          Fuente: {res.fuente} · atenciones de consulta externa por distrito de residencia, categoría CIE-10 y etapa de vida.
        </p>
      </div>

      <div style={CARD}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8, marginBottom: 8 }}>
          <strong style={{ fontSize: 13.5 }}>📋 Enfermedades (CIE-10) · {num(res.n_categorias)} categorías</strong>
          <div style={{ display: 'flex', gap: 6 }}>
            <input value={qInput} onChange={(e) => setQInput(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && setQ(qInput)}
              placeholder="Buscar enfermedad o código…" style={{ ...inp, width: 200 }} />
            <Button size="sm" onClick={() => setQ(qInput)}>🔎</Button>
          </div>
        </div>
        <p className="muted" style={{ fontSize: 11, margin: '0 0 8px' }}>Toca ▸ para ver el desglose por edad de cada enfermedad.</p>
        <div style={{ overflowX: 'auto', maxHeight: 480, overflowY: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12.5, minWidth: 520 }}>
            <thead>
              <tr style={{ borderBottom: '2px solid var(--line)', textAlign: 'left' }}>
                <th style={{ padding: '6px 8px', width: 28 }}></th>
                <th style={{ padding: '6px 8px' }}>Enfermedad</th>
                <th style={{ padding: '6px 8px', textAlign: 'right' }}>Casos</th>
                <th style={{ padding: '6px 8px' }}>Edad predominante</th>
              </tr>
            </thead>
            <tbody>
              {cats.map((c) => {
                const open = !!expanded[c.codigo];
                const topEtapa = Object.entries(c.etapas || {}).sort((a, b) => b[1] - a[1])[0];
                return (
                  <React.Fragment key={c.codigo}>
                    <tr style={{ borderBottom: open ? 'none' : '1px solid var(--line)' }}>
                      <td style={{ padding: '6px 8px' }}>
                        <button onClick={() => setExpanded((e) => ({ ...e, [c.codigo]: !e[c.codigo] }))}
                          style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--primary)', fontWeight: 800 }}>{open ? '▾' : '▸'}</button>
                      </td>
                      <td style={{ padding: '6px 8px' }}>
                        <div style={{ fontWeight: 600 }}>{c.codigo} · {cap(c.descripcion)}</div>
                        {c.grupo ? <div className="muted" style={{ fontSize: 10.5 }}>{cap(c.grupo)}</div> : null}
                      </td>
                      <td style={{ padding: '6px 8px', textAlign: 'right', fontWeight: 800, fontVariantNumeric: 'tabular-nums' }}>{num(c.casos)}</td>
                      <td style={{ padding: '6px 8px', color: 'var(--muted)' }}>{topEtapa ? `${ETAPA_LBL[topEtapa[0]] || topEtapa[0]} (${num(topEtapa[1])})` : '—'}</td>
                    </tr>
                    {open && (
                      <tr style={{ borderBottom: '1px solid var(--line)' }}>
                        <td />
                        <td colSpan={3} style={{ padding: '2px 8px 12px', background: 'var(--panel-2)' }}>
                          <div style={{ maxWidth: 420, paddingTop: 6 }}>
                            <div style={{ fontSize: 10, fontWeight: 800, color: 'var(--muted)', marginBottom: 4 }}>CASOS POR ETAPA DE VIDA</div>
                            <Bars obj={Object.fromEntries(Object.entries(c.etapas || {}).map(([k, v]) => [ETAPA_LBL[k] || k, v]))} tone="var(--info)" />
                          </div>
                        </td>
                      </tr>
                    )}
                  </React.Fragment>
                );
              })}
              {!cats.length && (
                <tr><td colSpan={4} style={{ padding: '12px 8px' }} className="muted">Sin resultados{q ? ` para «${q}»` : ''}.</td></tr>
              )}
            </tbody>
          </table>
        </div>
        {res.n_categorias > cats.length && !q && (
          <p className="muted" style={{ fontSize: 10.5, margin: '8px 0 0' }}>Mostrando las {cats.length} con más casos de {num(res.n_categorias)} — usa el buscador para encontrar el resto.</p>
        )}
      </div>
    </div>
  );
}

const SEGMENTS = [
  { id: 'seguridad', icon: '🛡️', label: 'Seguridad (PNP)', keys: ['crime_point', 'crime_district'] },
  { id: 'ipress', icon: '🏥', label: 'IPRESS oficiales', keys: ['ipress'] },
  { id: 'epidemio', icon: '🦟', label: 'Epidemiología', keys: ['epidemio'] },
  { id: 'morbilidad', icon: '🩺', label: 'Morbilidad (REUNIS)', keys: [] },
];

const SYNC_TASKS = [
  { id: 'crime', label: 'Seguridad · tu zona (1 km)' },
  { id: 'lima', label: 'Denuncias por distrito (Lima)' },
  { id: 'ipress', label: 'IPRESS oficiales (RENIPRESS · sin complemento)' },
  { id: 'epi', label: 'Epidemiología (MINSA)' },
];
const TASKS_LS = 'gmkt_of_tasks';

export function OfficialDataView({ toast: tp, navigate }) {
  const ft = useToast();
  const toast = tp || ft?.toast || (() => {});
  const [ni, setNi] = useState(false);
  const [seg, setSeg] = useState('seguridad');
  const [summary, setSummary] = useState(null);
  const [loc, setLoc] = useState(null);   // ubicación actual guardada en GeoMarket
  const [showSync, setShowSync] = useState(false);
  const [syncTasks, setSyncTasks] = useState(() => {
    try { const v = JSON.parse(localStorage.getItem(TASKS_LS) || 'null'); if (Array.isArray(v) && v.length) return v; } catch (e) { /* */ }
    return SYNC_TASKS.map((t) => t.id);
  });
  const [reloadKey, setReloadKey] = useState(0);
  // Sync RENIPRESS local en curso (loading mínimo de 3 s para que se vea el proceso).
  const [ipressSyncing, setIpressSyncing] = useState(false);
  // Distritos con morbilidad REUNIS: alimenta el selector y el contador del segmento.
  const [morbDistritos, setMorbDistritos] = useState([]);
  useEffect(() => {
    let vivo = true;
    fetchMorbilidadDistritos().then((r) => { if (vivo) setMorbDistritos(r?.distritos || []); }).catch(() => {});
    return () => { vivo = false; };
  }, [reloadKey]);

  const loadSummary = useCallback(async () => {
    try { setSummary(await fetchRecords({ per_page: 1 })); }
    catch (e) { if (isGate(e)) setNi(true); }
  }, []);
  useEffect(() => { loadSummary(); }, [loadSummary, reloadKey]);
  // Ubicación actual guardada en GeoMarket: se PINTA arriba para que quede claro
  // de qué zona son los datos oficiales de abajo.
  useEffect(() => {
    let vivo = true;
    fetchOverview().then((r) => { if (vivo && r?.location) setLoc(r.location); }).catch(() => {});
    return () => { vivo = false; };
  }, [reloadKey]);

  if (ni) return <NotInstalled icon="🏛️" title="Datos Oficiales" navigate={navigate} />;

  const countOf = (ds) => Number((summary?.datasets || []).find((d) => d.dataset === ds)?.n || 0);
  // Morbilidad no vive en geomarket_records: su contador son los distritos con data.
  const segCount = (s) => (s.id === 'morbilidad' ? morbDistritos.length : s.keys.reduce((acc, k) => acc + countOf(k), 0));

  const toggleTask = (id) => setSyncTasks((ts) => (ts.includes(id) ? ts.filter((x) => x !== id) : [...ts, id]));
  const doSync = async () => {
    if (!syncTasks.length) { toast('Elige al menos una tarea.', 'warning'); return; }
    try { localStorage.setItem(TASKS_LS, JSON.stringify(syncTasks)); } catch (e) { /* */ }
    setShowSync(false);
    // Seguridad y epidemiología siguen llegando por el complemento del navegador.
    const extTasks = syncTasks.filter((t) => t !== 'ipress');
    if (extTasks.length) {
      window.dispatchEvent(new CustomEvent('gmkt:sync-request', { detail: { tasks: extTasks } }));
      toast('Sincronizando en segundo plano… vuelve en unos segundos y refresca ↻', 'info');
    }
    // IPRESS ya NO usa el complemento: el backend lee el registro RENIPRESS
    // (CSV oficial), hace match por tu distrito y georreferencia con Google.
    // El loading dura mínimo 3 s para que el proceso sea visible.
    if (syncTasks.includes('ipress')) {
      setSeg('ipress'); setIpressSyncing(true);
      const minWait = new Promise((r) => setTimeout(r, 3000));
      try {
        const [res] = await Promise.all([syncRenipress(), minWait]);
        toast(res?.message || 'IPRESS oficiales sincronizadas ✓', 'success');
        setReloadKey((k) => k + 1);
      } catch (e) {
        await minWait;
        toast(e.message, 'warning');
      } finally { setIpressSyncing(false); }
    }
  };

  return (
    <section className="panel span-12">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: 12 }}>
        <div>
          <h2 style={{ margin: 0 }}>🏛️ Datos Oficiales</h2>
          <p className="muted" style={{ margin: '2px 0 0', fontSize: 12.5 }}>
            Denuncias PNP (tu zona y distritos de Lima), IPRESS oficiales RENIPRESS y epidemiología MINSA — guardadas en tu BD y sincronizadas desde tu navegador.
          </p>
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          <Button size="sm" onClick={() => navigate && navigate('extensions')} title="Instalar / gestionar los complementos">🧩 Instalar complemento</Button>
          <Button size="sm" onClick={() => setShowSync((v) => !v)}>🛰️ Sincronizar</Button>
          <Button size="sm" onClick={() => setReloadKey((k) => k + 1)}>↻</Button>
        </div>
      </div>

      {loc?.address && (
        <div style={{ ...CARD, margin: '12px 0 0', display: 'flex', alignItems: 'center', gap: 10, borderLeft: '4px solid var(--primary)', flexWrap: 'wrap' }}>
          <span style={{ fontSize: 18 }}>📍</span>
          <div style={{ minWidth: 0 }}>
            <div style={{ fontSize: 12.5, fontWeight: 800 }}>Tu ubicación actual (guardada en GeoMarket)</div>
            <div className="muted" style={{ fontSize: 12 }}>{loc.address}</div>
          </div>
          <span className="muted" style={{ fontSize: 11, marginLeft: 'auto', maxWidth: 260, textAlign: 'right' }}>
            Los datos oficiales de abajo son de esta zona. Si cambiaste la ubicación, pulsa 🛰️ Sincronizar para actualizarlos.
          </span>
        </div>
      )}

      {showSync && (
        <div style={{ ...CARD, margin: '14px 0', borderLeft: '4px solid var(--primary)', maxWidth: 520 }}>
          <strong style={{ fontSize: 13.5 }}>🛰️ ¿Qué quieres sincronizar?</strong>
          <p className="muted" style={{ fontSize: 11.5, margin: '4px 0 10px' }}>Seguridad y epidemiología se ejecutan con el complemento instalado. Las IPRESS se sincronizan directo del registro oficial RENIPRESS y se georreferencian con Google — sin complemento.</p>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 6 }}>
            {SYNC_TASKS.map((t) => (
              <label key={t.id} style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5, padding: '5px 8px', borderRadius: 8, border: '1px solid var(--line)', cursor: 'pointer', background: syncTasks.includes(t.id) ? 'color-mix(in srgb, var(--primary) 8%, var(--panel))' : 'var(--panel)' }}>
                <input type="checkbox" checked={syncTasks.includes(t.id)} onChange={() => toggleTask(t.id)} />
                {t.label}
              </label>
            ))}
          </div>
          <div style={{ display: 'flex', gap: 8, marginTop: 12, alignItems: 'center', flexWrap: 'wrap' }}>
            <Button size="sm" variant="primary" onClick={doSync}>🛰️ Sincronizar seleccionadas ({syncTasks.length})</Button>
            <button onClick={() => setSyncTasks(SYNC_TASKS.map((t) => t.id))} style={{ background: 'none', border: 'none', color: 'var(--primary)', fontSize: 11.5, fontWeight: 600, cursor: 'pointer' }}>Todas</button>
            <span className="muted" style={{ fontSize: 11 }}>· ¿sin complemento? <button onClick={() => navigate && navigate('extensions')} style={{ background: 'none', border: 'none', color: 'var(--primary)', fontSize: 11, fontWeight: 600, cursor: 'pointer', padding: 0 }}>instálalo aquí</button></span>
          </div>
        </div>
      )}

      {/* Segmentos */}
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', margin: '16px 0 14px' }}>
        {SEGMENTS.map((s) => {
          const active = seg === s.id;
          const n = segCount(s);
          return (
            <button key={s.id} onClick={() => setSeg(s.id)}
              style={{ cursor: 'pointer', border: `1px solid ${active ? 'var(--primary)' : 'var(--line)'}`, background: active ? 'var(--primary)' : 'var(--panel)', color: active ? '#fff' : 'var(--text)', borderRadius: 12, padding: '10px 16px', display: 'flex', alignItems: 'center', gap: 8, fontWeight: 700, fontSize: 13 }}>
              <span style={{ fontSize: 16 }}>{s.icon}</span>
              {s.label}
              <span style={{ fontSize: 11, fontWeight: 800, background: active ? 'rgba(255,255,255,.25)' : 'var(--panel-2)', color: active ? '#fff' : 'var(--muted)', borderRadius: 999, padding: '1px 8px' }}>{num(n)}</span>
            </button>
          );
        })}
      </div>

      {seg === 'seguridad' && <SafetySection key={`sec-${reloadKey}`} toast={toast} />}
      {seg === 'ipress' && (ipressSyncing ? <IpressSyncingCard /> : <IpressSection key={`ip-${reloadKey}`} toast={toast} />)}
      {seg === 'epidemio' && <EpidemioSection key={`ep-${reloadKey}`} toast={toast} />}
      {seg === 'morbilidad' && <MorbilidadSection key={`mb-${reloadKey}`} toast={toast} distritos={morbDistritos} />}
    </section>
  );
}
