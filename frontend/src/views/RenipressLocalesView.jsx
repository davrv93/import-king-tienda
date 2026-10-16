import React, { useCallback, useEffect, useState } from 'react';
import { Button, useToast } from '../core/shared.jsx';
import { NotInstalled, CARD, num, isGate } from '../components/microapps/kit.jsx';
import { fetchRenipressDirectorio } from '../services/geoMarketGoogleService.js';

// ══════════════════════════════════════════════════════════════════════════
// Reporte "Locales del IPRESS" — el registro RENIPRESS (SUSALUD) completo:
// 26,778 establecimientos de salud del país, georreferenciados con Google
// (batch nacional 2026-07-21). Filtros en cascada dpto → provincia → distrito.
// ══════════════════════════════════════════════════════════════════════════

const inp = { padding: '7px 9px', borderRadius: 8, border: '1px solid var(--line-strong)', fontSize: 12.5, background: 'var(--panel)', color: 'var(--text)' };
const PRECISION = {
  ROOFTOP: ['Exacta', 'var(--success)'],
  RANGE_INTERPOLATED: ['Cuadra', 'var(--info)'],
  GEOMETRIC_CENTER: ['Vía/zona', 'var(--warning)'],
  APPROXIMATE: ['Aprox.', 'var(--muted)'],
};

export function RenipressLocalesView({ toast: tp, navigate }) {
  const ft = useToast();
  const toast = tp || ft?.toast || (() => {});
  const [ni, setNi] = useState(false);
  const [d, setD] = useState(null);
  const [loading, setLoading] = useState(true);
  const [dep, setDep] = useState('');
  const [prov, setProv] = useState('');
  const [dist, setDist] = useState('');
  const [q, setQ] = useState('');
  const [qInput, setQInput] = useState('');
  const [soloGeo, setSoloGeo] = useState(false);
  const [page, setPage] = useState(1);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setD(await fetchRenipressDirectorio({
        departamento: dep, provincia: prov, distrito: dist,
        q, solo_geo: soloGeo ? 1 : '', page, per_page: 20,
      }));
    } catch (e) {
      if (isGate(e)) setNi(true); else toast(e.message, 'warning');
    } finally { setLoading(false); }
  }, [dep, prov, dist, q, soloGeo, page, toast]);
  useEffect(() => { load(); }, [load]);

  if (ni) return <NotInstalled icon="🏥" title="Locales del IPRESS" navigate={navigate} />;

  const rows = d?.data || [];
  const f = d?.facetas || {};
  const lastPage = d?.last_page || 1;

  return (
    <section className="panel span-12" style={{ paddingBottom: 28, marginBottom: 48 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: 12 }}>
        <div>
          <h2 style={{ margin: 0 }}>🏥 Locales del IPRESS</h2>
          <p className="muted" style={{ margin: '2px 0 0', fontSize: 12.5 }}>
            Registro RENIPRESS (SUSALUD) del país, georreferenciado con Google. Filtra por departamento, provincia y distrito.
          </p>
        </div>
        {d && (
          <div style={{ textAlign: 'right' }}>
            <div style={{ fontSize: 20, fontWeight: 850 }}>{num(d.total)} <span style={{ fontSize: 11.5, fontWeight: 650, color: 'var(--muted)' }}>locales</span></div>
            <div className="muted" style={{ fontSize: 11 }}>📍 {num(d.con_geo)} con posición ({d.total ? Math.round(d.con_geo / d.total * 100) : 0}%)</div>
          </div>
        )}
      </div>

      {/* Filtros en cascada */}
      <div style={{ ...CARD, margin: '14px 0 12px', display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
        <select value={dep} style={{ ...inp, minWidth: 160 }}
          onChange={(e) => { setDep(e.target.value); setProv(''); setDist(''); setPage(1); }}>
          <option value="">Todos los departamentos</option>
          {(f.departamentos || []).map((x) => <option key={x} value={x}>{x}</option>)}
        </select>
        <select value={prov} disabled={!dep} style={{ ...inp, minWidth: 150, opacity: dep ? 1 : 0.5 }}
          onChange={(e) => { setProv(e.target.value); setDist(''); setPage(1); }}>
          <option value="">{dep ? 'Todas las provincias' : 'Provincia'}</option>
          {(f.provincias || []).map((x) => <option key={x} value={x}>{x}</option>)}
        </select>
        <select value={dist} disabled={!prov} style={{ ...inp, minWidth: 150, opacity: prov ? 1 : 0.5 }}
          onChange={(e) => { setDist(e.target.value); setPage(1); }}>
          <option value="">{prov ? 'Todos los distritos' : 'Distrito'}</option>
          {(f.distritos || []).map((x) => <option key={x} value={x}>{x}</option>)}
        </select>
        <input value={qInput} onChange={(e) => setQInput(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && (setPage(1), setQ(qInput))}
          placeholder="Nombre, dirección o código…" style={{ ...inp, flex: '1 1 200px' }} />
        <Button size="sm" onClick={() => { setPage(1); setQ(qInput); }}>🔎 Buscar</Button>
        <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
          <input type="checkbox" checked={soloGeo} onChange={(e) => { setSoloGeo(e.target.checked); setPage(1); }} />
          solo con posición
        </label>
      </div>

      {/* Tabla */}
      {loading && !rows.length ? <p className="muted">Cargando registro…</p> : (
        <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12.3, minWidth: 720 }}>
            <thead>
              <tr style={{ borderBottom: '2px solid var(--line)', textAlign: 'left' }}>
                <th style={{ padding: '6px 8px' }}>Establecimiento</th>
                <th style={{ padding: '6px 8px' }}>Estado</th>
                <th style={{ padding: '6px 8px' }}>Ubicación</th>
                <th style={{ padding: '6px 8px' }}>Dirección</th>
                <th style={{ padding: '6px 8px' }}>Posición</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const [pl, pt] = PRECISION[r.precision] || [null, null];
                return (
                  <tr key={r.codigo_unico} style={{ borderBottom: '1px solid var(--line)' }}>
                    <td style={{ padding: '7px 8px' }}>
                      <div style={{ fontWeight: 650 }}>{r.nombre}</div>
                      <div className="muted" style={{ fontSize: 10 }}>RENIPRESS {r.codigo_unico}</div>
                    </td>
                    <td style={{ padding: '7px 8px' }}>
                      {/activo/i.test(r.estado || '')
                        ? <span style={{ fontSize: 9, fontWeight: 800, color: '#fff', background: 'var(--success)', borderRadius: 999, padding: '1px 7px' }}>ACTIVO</span>
                        : <span style={{ fontSize: 9, fontWeight: 700, color: 'var(--muted)', border: '1px solid var(--line)', borderRadius: 999, padding: '1px 7px' }}>{r.estado || '—'}</span>}
                    </td>
                    <td style={{ padding: '7px 8px', fontSize: 11.5 }}>
                      {r.distrito}
                      <div className="muted" style={{ fontSize: 10 }}>{r.provincia} · {r.departamento}</div>
                    </td>
                    <td style={{ padding: '7px 8px', fontSize: 11, color: 'var(--muted)', maxWidth: 260 }}>{r.direccion || '—'}</td>
                    <td style={{ padding: '7px 8px', whiteSpace: 'nowrap' }}>
                      {r.lat != null ? (
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                          {pl && <span style={{ fontSize: 9, fontWeight: 750, color: pt, border: `1px solid ${pt}`, borderRadius: 999, padding: '1px 7px' }}>{pl}</span>}
                          <a href={r.maps_url} target="_blank" rel="noreferrer" style={{ fontSize: 11, color: 'var(--primary)', fontWeight: 650 }}>mapa ↗</a>
                        </span>
                      ) : <span className="muted" style={{ fontSize: 10.5 }}>sin posición</span>}
                    </td>
                  </tr>
                );
              })}
              {!rows.length && <tr><td colSpan={5} className="muted" style={{ padding: 14, textAlign: 'center' }}>Sin resultados con estos filtros.</td></tr>}
            </tbody>
          </table>
        </div>
      )}

      <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', gap: 10, marginTop: 12 }}>
        <Button size="sm" disabled={page <= 1 || loading} onClick={() => setPage((p) => Math.max(1, p - 1))}>← Anterior</Button>
        <span style={{ fontSize: 12.5, fontWeight: 600 }}>{d?.page || 1} / {lastPage}</span>
        <Button size="sm" disabled={page >= lastPage || loading} onClick={() => setPage((p) => Math.min(lastPage, p + 1))}>Siguiente →</Button>
      </div>
      <p className="muted" style={{ fontSize: 10.5, marginTop: 10 }}>{d?.fuente || ''}</p>
    </section>
  );
}
