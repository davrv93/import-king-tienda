// ═══════════════════════════════════════════════════════════════════════════
// CLIENTES INNOMAX v2 — arquitectura escalable en tres niveles con ruta propia
// (canvas «Clientes INNOMAX», 31/08/2026):
//
//   /clientes                      → lista plana: búsqueda EN SERVIDOR + paginación
//   /clientes/:id                  → ficha: KPIs mini, contacto y sedes navegables
//   /clientes/:id/sedes/:sedeId    → la gestión: equipos/incidencias/mantenimientos
//
// El panel maestro-detalle anterior moría con miles de clientes; aquí cada
// nivel es una URL (sobrevive F5, se comparte) y «Volver» se deriva del padre.
// KPIs deliberadamente MINI (píldoras ~52px) a pedido del dueño.
// ═══════════════════════════════════════════════════════════════════════════

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { apiFetch, asArray, Button, intFmt, useToast } from '../core/shared.jsx';
import { FormularioCliente, CLIENTE_VACIO } from './InnomaxCatalogosView.jsx';

const NAVY = '#0d2340';
const VERDE = '#00a651';
const CERRADOS = ['resuelta', 'resuelto', 'cerrado'];
const ESTADOS = {
  pendiente:  { label: 'Pendiente',  color: '#e0a109' },
  evaluacion: { label: 'Evaluación', color: '#2b7fd4' },
  proceso:    { label: 'En proceso', color: '#6d34b8' },
  resuelta:   { label: 'Resuelta',   color: VERDE },
};

const fechaCorta = (v) => {
  if (!v) return null;
  const d = new Date(v);
  return isNaN(d) ? null : d.toLocaleDateString('es-PE', { day: '2-digit', month: 'short' });
};

/** KPI mini: píldora de ~52px — la versión chica que pidió el dueño. */
function KpiMini({ label, value, tone }) {
  const color = tone === 'warn' ? '#c2780a' : tone === 'err' ? '#dc2626' : 'var(--text,#0f172a)';
  return (
    <div style={{ border: '1px solid var(--line,#dde4ec)', borderRadius: 10, padding: '7px 13px', minWidth: 92,
      borderColor: tone === 'warn' ? 'rgba(194,120,10,.35)' : tone === 'err' ? 'rgba(220,38,38,.35)' : 'var(--line,#dde4ec)' }}>
      <div style={{ fontSize: 10, fontWeight: 700, letterSpacing: '.05em', textTransform: 'uppercase', color: 'var(--muted,#64748b)' }}>{label}</div>
      <div style={{ fontSize: 17, fontWeight: 800, lineHeight: 1.2, color, fontVariantNumeric: 'tabular-nums' }}>{value}</div>
    </div>
  );
}

function EstadoChip({ estado }) {
  const e = ESTADOS[estado] || { label: estado || '—', color: '#64748b' };
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 11.5, fontWeight: 700, color: e.color, whiteSpace: 'nowrap' }}>
      <span style={{ width: 7, height: 7, borderRadius: 999, background: e.color }} />{e.label}
    </span>
  );
}

const NumInc = ({ children }) => <span className="num-inc">{children}</span>;

function Miga({ tramos }) {
  // Migas del nivel: los tramos con view/params navegan; el último es el actual.
  return (
    <div style={{ display: 'flex', gap: 5, alignItems: 'center', fontSize: 11.5, fontWeight: 600, color: 'var(--muted,#94a3b8)', marginBottom: 8 }}>
      {tramos.map((t, i) => (
        <React.Fragment key={i}>
          {i > 0 && <span style={{ color: 'var(--line-strong,#cbd5e1)' }}>›</span>}
          {t.onClick
            ? <button type="button" onClick={t.onClick} style={{ border: 0, background: 'none', padding: 0, font: 'inherit', color: 'var(--primary,#067a6f)', cursor: 'pointer' }}>{t.label}</button>
            : <b style={{ color: 'var(--text-2,#334155)' }}>{t.label}</b>}
        </React.Fragment>
      ))}
    </div>
  );
}

const thS = { textAlign: 'left', padding: '7px 12px', fontSize: 11, letterSpacing: '.04em', fontWeight: 700, color: 'var(--text-2,#334155)', textTransform: 'uppercase', background: 'var(--panel-2,#f8fafc)', position: 'sticky', top: 0, zIndex: 1, borderBottom: '1px solid var(--line-strong,#cbd5e1)' };
const tdS = { padding: '9px 12px', borderTop: '1px solid var(--line,#dde4ec)', verticalAlign: 'middle' };

// ═══════════ NIVEL 1 · /clientes ═══════════
export function InnomaxClientesListaView({ toast: toastProp, navigate }) {
  const ft = useToast();
  const aviso = toastProp || ft?.toast || (() => {});
  const [items, setItems] = useState([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [lastPage, setLastPage] = useState(1);
  const [porPagina, setPorPagina] = useState(25);
  const [buscar, setBuscar] = useState('');
  const [soloAbiertas, setSoloAbiertas] = useState(false);
  const [form, setForm] = useState(null);   // modal de alta (reutiliza el formulario del catálogo)
  const [loading, setLoading] = useState(true);

  // La búsqueda viaja al servidor con un pequeño respiro de tecleo.
  useEffect(() => {
    const t = setTimeout(() => cargar(1), buscar ? 350 : 0);
    return () => clearTimeout(t);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [buscar, porPagina]);

  const cargar = useCallback(async (pagina = page) => {
    setLoading(true);
    try {
      const qs = new URLSearchParams({ page: String(pagina), per_page: String(porPagina) });
      if (buscar.trim()) qs.set('buscar', buscar.trim());
      const r = await apiFetch(`/innomax/clientes?${qs}`);
      setItems(asArray(r?.items)); setTotal(r?.total || 0);
      setPage(r?.page || pagina); setLastPage(r?.last_page || 1);
    } catch (e) { aviso(e.message || 'No se pudo cargar la lista.', 'danger'); }
    finally { setLoading(false); }
  }, [page, porPagina, buscar, aviso]);

  const visibles = soloAbiertas ? items.filter(c => Number(c.abiertas_count) > 0) : items;
  const conAbiertas = items.filter(c => Number(c.abiertas_count) > 0).length;

  return (
    <section className="panel span-12 inx">
      <FormularioCliente abierto={!!form} inicial={form} onCerrar={() => setForm(null)}
        onGuardado={() => { setForm(null); cargar(1); }} aviso={aviso} />
      {/* Una fila: identidad + buscador protagonista + primario */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 12, flexWrap: 'wrap' }}>
        <h2 style={{ margin: 0, fontSize: 18, fontWeight: 800, letterSpacing: '-.015em', borderLeft: `4px solid ${NAVY}`, paddingLeft: 10 }}>Clientes</h2>
        <span style={{ fontSize: 12.5, color: 'var(--muted,#64748b)', fontVariantNumeric: 'tabular-nums' }}>{loading ? '…' : `${intFmt(total)} en total`}</span>
        <span style={{ flex: '1 1 220px', maxWidth: 420, display: 'inline-flex', alignItems: 'center', gap: 8, border: '1.5px solid var(--line,#dde4ec)', borderRadius: 999, padding: '6px 14px', background: 'var(--panel,#fff)' }}>
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="var(--muted,#94a3b8)" strokeWidth="2.2" strokeLinecap="round"><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></svg>
          <input value={buscar} onChange={e => setBuscar(e.target.value)} placeholder="Buscar por nombre o RUC…"
            style={{ border: 0, outline: 'none', background: 'transparent', font: 'inherit', fontSize: 13, width: '100%', color: 'inherit' }} />
        </span>
        <button type="button" onClick={() => setSoloAbiertas(v => !v)}
          style={{ cursor: 'pointer', border: '1.5px solid', borderRadius: 999, padding: '3px 11px', fontSize: 11.5, fontWeight: 700,
            borderColor: soloAbiertas ? 'var(--warning,#c2780a)' : 'var(--line,#dde4ec)',
            background: soloAbiertas ? 'rgba(194,120,10,.08)' : 'var(--panel,#fff)', color: 'var(--warning,#c2780a)' }}>
          Con incidencias {conAbiertas ? intFmt(conAbiertas) : ''}
        </button>
        <span style={{ flex: 1 }} />
        <Button variant="primary" onClick={() => setForm({ ...CLIENTE_VACIO })} style={{ whiteSpace: 'nowrap' }}>+ Nuevo cliente</Button>
      </div>

      <div style={{ overflow: 'auto', maxHeight: 'max(360px, calc(100vh - 240px))', border: '1px solid var(--line,#dde4ec)', borderRadius: 12 }}>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
          <thead><tr>
            <th style={thS}>Cliente</th>
            <th style={{ ...thS, textAlign: 'right' }}>Sedes</th>
            <th style={{ ...thS, textAlign: 'right' }}>Equipos</th>
            <th style={thS}>Incidencias abiertas</th>
            <th style={thS}>Último ticket</th>
            <th style={{ ...thS, width: 30 }} />
          </tr></thead>
          <tbody>
            {loading && <tr><td colSpan={6} style={{ padding: 28, textAlign: 'center', color: 'var(--muted,#64748b)' }}>Cargando…</td></tr>}
            {!loading && visibles.length === 0 && (
              <tr><td colSpan={6} style={{ padding: 28, textAlign: 'center', color: 'var(--muted,#64748b)' }}>
                {buscar ? 'Nada coincide con la búsqueda.' : 'Aún no hay clientes con ficha. Créalos desde «+ Nuevo cliente».'}
              </td></tr>
            )}
            {visibles.map(c => (
              <tr key={c.id} style={{ cursor: 'pointer' }} onClick={() => navigate?.('innomax_cliente_detalle', { id: c.id })}>
                <td style={tdS}>
                  <strong>{c.nombre || `Cliente ${c.id}`}</strong>
                  {c.documento && <><br /><span style={{ fontSize: 11.5, color: 'var(--muted,#64748b)', fontVariantNumeric: 'tabular-nums' }}>{c.documento}</span></>}
                </td>
                <td style={{ ...tdS, textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>{intFmt(c.sedes_count || 0)}</td>
                <td style={{ ...tdS, textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>{intFmt(c.equipos_count || 0)}</td>
                <td style={tdS}>
                  {Number(c.abiertas_count) > 0
                    ? <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 11.5, fontWeight: 700, color: 'var(--warning,#c2780a)', background: 'rgba(194,120,10,.1)', borderRadius: 999, padding: '2px 10px' }}>● {c.abiertas_count} abierta{Number(c.abiertas_count) === 1 ? '' : 's'}</span>
                    : <span style={{ color: 'var(--muted-2,#94a3b8)', fontSize: 11.5 }}>—</span>}
                </td>
                <td style={tdS}>
                  {c.ultimo_ticket
                    ? <><NumInc>{c.ultimo_ticket}</NumInc>{fechaCorta(c.ultimo_ticket_at) && <span style={{ color: 'var(--muted,#94a3b8)', fontSize: 12 }}> · {fechaCorta(c.ultimo_ticket_at)}</span>}</>
                    : <span style={{ color: 'var(--muted-2,#94a3b8)', fontSize: 12 }}>sin tickets</span>}
                </td>
                <td style={{ ...tdS, color: 'var(--muted-2,#94a3b8)' }}>›</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '9px 4px 0', fontSize: 12, color: 'var(--muted,#64748b)', fontVariantNumeric: 'tabular-nums', flexWrap: 'wrap', gap: 8 }}>
        <span>{total ? `${(page - 1) * porPagina + 1}–${Math.min(page * porPagina, total)} de ${intFmt(total)}` : '0 resultados'}</span>
        <span style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}>
          Filas
          <select value={porPagina} onChange={e => setPorPagina(Number(e.target.value))} style={{ width: 'auto', minHeight: 28, padding: '2px 6px' }}>
            {[25, 50, 100].map(n => <option key={n} value={n}>{n}</option>)}
          </select>
          <Button size="sm" disabled={page <= 1 || loading} onClick={() => cargar(1)}>«</Button>
          <Button size="sm" disabled={page <= 1 || loading} onClick={() => cargar(page - 1)}>‹</Button>
          <span>{page} / {lastPage}</span>
          <Button size="sm" disabled={page >= lastPage || loading} onClick={() => cargar(page + 1)}>›</Button>
          <Button size="sm" disabled={page >= lastPage || loading} onClick={() => cargar(lastPage)}>»</Button>
        </span>
      </div>
    </section>
  );
}

// ═══════════ NIVEL 2 · /clientes/:id ═══════════
export function InnomaxClienteDetalleView({ toast: toastProp, navigate, routeParams }) {
  const ft = useToast();
  const aviso = toastProp || ft?.toast || (() => {});
  const id = Number(routeParams?.id || 0);
  const [d, setD] = useState(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  // Buscador y filtros de la ficha (pedido 31/08): con decenas de sedes no se
  // podía encontrar una, ni ver solo las que tienen incidencias abiertas.
  const [buscarSede, setBuscarSede] = useState('');
  const [soloAbiertas, setSoloAbiertas] = useState(false);
  const [estadoInc, setEstadoInc] = useState('');

  const cargar = useCallback(async () => {
    if (!id) { setError('Cliente no indicado.'); setLoading(false); return; }
    setLoading(true); setError('');
    try { setD(await apiFetch(`/innomax/clientes/${id}/detalle`)); }
    catch (e) { setError(e.message || 'No se pudo cargar la ficha.'); }
    finally { setLoading(false); }
  }, [id]);
  useEffect(() => { cargar(); }, [cargar]);

  const f = d?.ficha; const k = d?.kpis || {};
  const contacto = f ? [f.documento && `${String(f.tipo_documento || '').toUpperCase()} ${f.documento}`.trim(), f.email, f.telefono].filter(Boolean).join(' · ') : '';

  const sedes = asArray(d?.sedes);
  const q = buscarSede.trim().toLowerCase();
  const sedesVisibles = sedes
    .filter(s => !soloAbiertas || Number(s.abiertas_count) > 0)
    .filter(s => !q || [s.nombre, s.codigo, s.direccion, s.distrito, s.provincia]
      .some(v => String(v || '').toLowerCase().includes(q)));
  const sedesConAbiertas = sedes.filter(s => Number(s.abiertas_count) > 0).length;

  const ultimas = asArray(d?.ultimas);
  const ultimasVisibles = estadoInc ? ultimas.filter(t => String(t.estado) === estadoInc) : ultimas;
  const porEstado = ultimas.reduce((m, t) => { const e = String(t.estado || ''); m[e] = (m[e] || 0) + 1; return m; }, {});

  return (
    <section className="panel span-12 inx">
      <Miga tramos={[{ label: 'Clientes', onClick: () => navigate?.('innomax_clientes') }, { label: f?.nombre || `Cliente ${id}` }]} />

      {error ? (
        <div style={{ padding: 24, textAlign: 'center' }}>
          <p style={{ color: 'var(--danger,#dc2626)', fontWeight: 650 }}>{error}</p>
          <Button size="sm" variant="primary" onClick={cargar}>Reintentar</Button>
        </div>
      ) : loading ? <p className="muted" style={{ padding: 20 }}>Cargando la ficha…</p> : (
        <>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 12, flexWrap: 'wrap' }}>
            <Button size="sm" onClick={() => navigate?.('innomax_clientes')}>← Volver</Button>
            <div style={{ minWidth: 0, flex: 1 }}>
              <h2 style={{ margin: 0, fontSize: 18, fontWeight: 800, letterSpacing: '-.015em' }}>{f?.nombre || `Cliente ${id}`}</h2>
              {contacto && <span style={{ fontSize: 12, color: 'var(--muted,#64748b)' }}>{contacto}</span>}
              {f?.direccion && <span style={{ fontSize: 12, color: 'var(--muted,#94a3b8)' }}> · {f.direccion}</span>}
            </div>
            {/* KPIs MINI, en la misma fila de la cabecera: informan sin robar pantalla */}
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <KpiMini label="Sedes" value={intFmt(k.sedes || 0)} />
              <KpiMini label="Equipos" value={intFmt(k.equipos || 0)} />
              <KpiMini label="Abiertas" value={intFmt(k.abiertas || 0)} tone={k.abiertas ? 'warn' : undefined} />
              <KpiMini label="Sin técnico" value={intFmt(k.sin_tecnico || 0)} tone={k.sin_tecnico ? 'err' : undefined} />
              <KpiMini label="Manten." value={intFmt(k.mantenimientos || 0)} />
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 10, margin: '4px 0 8px', flexWrap: 'wrap' }}>
            <span style={{ fontSize: 13.5, fontWeight: 750 }}>
              Sedes <span style={{ color: 'var(--muted,#64748b)', fontWeight: 400, fontSize: 12 }}>— entra a una para gestionar sus equipos e incidencias</span>
            </span>
            <span style={{ flex: 1 }} />
            {/* Buscador de sedes (client-side: la ficha ya las trae todas) */}
            <span style={{ flex: '0 1 260px', display: 'inline-flex', alignItems: 'center', gap: 7, border: '1.5px solid var(--line,#dde4ec)', borderRadius: 999, padding: '4px 12px', background: 'var(--panel,#fff)' }}>
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="var(--muted,#64748b)" strokeWidth="2.2" strokeLinecap="round"><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></svg>
              <input value={buscarSede} onChange={e => setBuscarSede(e.target.value)} placeholder="Buscar sede, código o distrito…"
                style={{ border: 0, outline: 'none', background: 'transparent', font: 'inherit', fontSize: 12.5, width: '100%', color: 'inherit', minHeight: 0 }} />
            </span>
            <button type="button" onClick={() => setSoloAbiertas(v => !v)}
              style={{ cursor: 'pointer', border: '1.5px solid', borderRadius: 999, padding: '3px 11px', fontSize: 11.5, fontWeight: 700,
                borderColor: soloAbiertas ? 'var(--warning,#c2780a)' : 'var(--line,#dde4ec)',
                background: soloAbiertas ? 'rgba(194,120,10,.08)' : 'var(--panel,#fff)', color: 'var(--warning,#c2780a)' }}>
              Con abiertas {sedesConAbiertas ? intFmt(sedesConAbiertas) : ''}
            </button>
          </div>
          <div style={{ border: '1px solid var(--line,#dde4ec)', borderRadius: 12, overflow: 'hidden', marginBottom: 16 }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
              <thead><tr>
                <th style={thS}>Código</th><th style={thS}>Sede</th><th style={thS}>Ubicación</th>
                <th style={{ ...thS, textAlign: 'right' }}>Equipos</th><th style={thS}>Abiertas</th><th style={{ ...thS, width: 30 }} />
              </tr></thead>
              <tbody>
                {sedesVisibles.length === 0 && <tr><td colSpan={6} style={{ padding: 22, textAlign: 'center', color: 'var(--muted,#64748b)' }}>
                  {sedes.length === 0 ? 'Este cliente aún no tiene sedes registradas.' : 'Ninguna sede coincide con la búsqueda o el filtro.'}
                </td></tr>}
                {sedesVisibles.map(s => (
                  <tr key={s.id} style={{ cursor: 'pointer' }} onClick={() => navigate?.('innomax_sede_detalle', { id, sedeId: s.id })}>
                    <td style={{ ...tdS, fontFamily: 'ui-monospace,monospace', fontWeight: 700, color: NAVY }}>{s.codigo || '—'}</td>
                    <td style={tdS}><strong>{s.nombre}</strong></td>
                    <td style={{ ...tdS, color: 'var(--text-2,#334155)' }}>{[s.distrito, s.provincia].filter(Boolean).join(', ') || s.direccion || '—'}</td>
                    <td style={{ ...tdS, textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>{intFmt(s.equipos_count || 0)}</td>
                    <td style={tdS}>{Number(s.abiertas_count) > 0
                      ? <span style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--warning,#c2780a)' }}>● {s.abiertas_count}</span>
                      : <span style={{ color: 'var(--muted-2,#94a3b8)', fontSize: 11.5 }}>—</span>}</td>
                    <td style={{ ...tdS, color: 'var(--muted-2,#94a3b8)' }}>›</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 8, margin: '0 0 8px', flexWrap: 'wrap' }}>
            <span style={{ fontSize: 13.5, fontWeight: 750 }}>Últimas incidencias del cliente</span>
            <span style={{ flex: 1 }} />
            {/* Filtro por estado: un clic acota, repetirlo lo quita */}
            {Object.entries(ESTADOS).filter(([clave]) => porEstado[clave]).map(([clave, e]) => (
              <button key={clave} type="button" onClick={() => setEstadoInc(v => v === clave ? '' : clave)}
                style={{ cursor: 'pointer', border: '1.5px solid', borderRadius: 999, padding: '2px 10px', fontSize: 11, fontWeight: 700,
                  borderColor: estadoInc === clave ? e.color : 'var(--line,#dde4ec)',
                  background: estadoInc === clave ? `${e.color}14` : 'var(--panel,#fff)', color: e.color }}>
                {e.label} {porEstado[clave]}
              </button>
            ))}
          </div>
          <div style={{ border: '1px solid var(--line,#dde4ec)', borderRadius: 12, overflow: 'hidden' }}>
            {ultimasVisibles.length === 0 && <div style={{ padding: 18, textAlign: 'center', color: 'var(--muted,#64748b)', fontSize: 12.5 }}>
              {ultimas.length === 0 ? 'Sin incidencias registradas.' : 'Ninguna incidencia con ese estado.'}
            </div>}
            {ultimasVisibles.map((t, i) => (
              <div key={i} style={{ display: 'flex', gap: 12, padding: '8px 12px', alignItems: 'center', borderTop: i ? '1px dashed var(--line,#dde4ec)' : 0, fontSize: 12.5 }}>
                <NumInc>{t.numero}</NumInc>
                <span style={{ flex: 1, color: 'var(--text-2,#334155)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{t.falla || '—'}</span>
                <span style={{ color: 'var(--muted,#64748b)' }}>{t.sede || ''}</span>
                <EstadoChip estado={t.estado} />
              </div>
            ))}
          </div>
        </>
      )}
    </section>
  );
}

// ═══════════ NIVEL 3 · /clientes/:id/sedes/:sedeId ═══════════
export function InnomaxSedeDetalleView({ toast: toastProp, navigate, routeParams }) {
  const ft = useToast();
  const aviso = toastProp || ft?.toast || (() => {});
  const id = Number(routeParams?.id || 0);
  const sedeId = Number(routeParams?.subId || routeParams?.sedeId || 0);
  const [cliente, setCliente] = useState(null);
  const [equipos, setEquipos] = useState([]);
  const [tickets, setTickets] = useState([]);
  const [mants, setMants] = useState([]);
  const [tab, setTab] = useState('equipos');
  const [sistema, setSistema] = useState(0);
  const [loading, setLoading] = useState(true);

  const cargar = useCallback(async () => {
    setLoading(true);
    const [c, e, t, m] = await Promise.allSettled([
      apiFetch(`/innomax/clientes/${id}/detalle`),
      apiFetch(`/innomax/equipos?sede_id=${sedeId}`),
      apiFetch(`/innomax/tickets?sede_id=${sedeId}&per_page=100`),
      apiFetch(`/innomax/mantenimientos?sede_id=${sedeId}`),
    ]);
    if (c.status === 'fulfilled') setCliente(c.value);
    if (e.status === 'fulfilled') setEquipos(asArray(e.value?.items || e.value));
    if (t.status === 'fulfilled') setTickets(asArray(t.value?.data || t.value?.items || t.value));
    if (m.status === 'fulfilled') setMants(asArray(m.value?.items || m.value));
    if (c.status === 'rejected') aviso(c.reason?.message || 'No se pudo cargar la sede.', 'danger');
    setLoading(false);
  }, [id, sedeId, aviso]);
  useEffect(() => { cargar(); }, [cargar]);

  const sede = asArray(cliente?.sedes).find(s => Number(s.id) === sedeId);
  const nombreCliente = cliente?.ficha?.nombre || `Cliente ${id}`;
  const abiertas = tickets.filter(t => !CERRADOS.includes(String(t.estado)));

  const porSistema = useMemo(() => {
    const m = new Map();
    equipos.forEach(e => { const s = e.sistema || 'Sin sistema'; m.set(s, (m.get(s) || 0) + 1); });
    return [...m.entries()];
  }, [equipos]);
  const equiposVisibles = sistema ? equipos.filter(e => (e.sistema || 'Sin sistema') === sistema) : equipos;

  return (
    <section className="panel span-12 inx">
      <Miga tramos={[
        { label: 'Clientes', onClick: () => navigate?.('innomax_clientes') },
        { label: nombreCliente, onClick: () => navigate?.('innomax_cliente_detalle', { id }) },
        { label: sede?.nombre || `Sede ${sedeId}` },
      ]} />

      <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 10, flexWrap: 'wrap' }}>
        <Button size="sm" onClick={() => navigate?.('innomax_cliente_detalle', { id })}>← {nombreCliente}</Button>
        <div style={{ minWidth: 0, flex: 1 }}>
          <h2 style={{ margin: 0, fontSize: 18, fontWeight: 800, letterSpacing: '-.015em' }}>
            {sede?.nombre || `Sede ${sedeId}`}{' '}
            {sede?.codigo && <span style={{ fontFamily: 'ui-monospace,monospace', fontSize: 13, color: NAVY, fontWeight: 700 }}>{sede.codigo}</span>}
          </h2>
          <span style={{ fontSize: 12, color: 'var(--muted,#64748b)' }}>
            {[sede?.direccion, [sede?.distrito, sede?.provincia].filter(Boolean).join(', ')].filter(Boolean).join(' · ') || '—'}
          </span>
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          <KpiMini label="Equipos" value={intFmt(equipos.length)} />
          <KpiMini label="Abiertas" value={intFmt(abiertas.length)} tone={abiertas.length ? 'warn' : undefined} />
        </div>
      </div>

      <div className="cash-tabs" style={{ marginTop: 0, marginBottom: 12 }}>
        <button type="button" className={tab === 'equipos' ? 'active' : ''} onClick={() => setTab('equipos')}>Equipos</button>
        <button type="button" className={tab === 'incidencias' ? 'active' : ''} onClick={() => setTab('incidencias')}>Incidencias {abiertas.length ? <b style={{ color: 'var(--warning,#c2780a)' }}>{abiertas.length}</b> : null}</button>
        <button type="button" className={tab === 'mantenimientos' ? 'active' : ''} onClick={() => setTab('mantenimientos')}>Mantenimientos</button>
      </div>

      {loading ? <p className="muted" style={{ padding: 16 }}>Cargando la sede…</p> : tab === 'equipos' ? (
        <>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 10 }}>
            <button type="button" onClick={() => setSistema(0)}
              style={{ cursor: 'pointer', border: '1.5px solid', borderColor: !sistema ? 'var(--primary,#067a6f)' : 'var(--line,#dde4ec)', background: !sistema ? 'var(--primary-bg,rgba(6,122,111,.08))' : 'var(--panel,#fff)', borderRadius: 999, padding: '3px 10px', fontSize: 11.5, fontWeight: 700 }}>
              Todos <b style={{ fontVariantNumeric: 'tabular-nums' }}>{equipos.length}</b>
            </button>
            {porSistema.map(([nom, n]) => (
              <button key={nom} type="button" onClick={() => setSistema(s => s === nom ? 0 : nom)}
                style={{ cursor: 'pointer', border: '1.5px solid', borderColor: sistema === nom ? 'var(--primary,#067a6f)' : 'var(--line,#dde4ec)', background: sistema === nom ? 'var(--primary-bg,rgba(6,122,111,.08))' : 'var(--panel,#fff)', borderRadius: 999, padding: '3px 10px', fontSize: 11.5, fontWeight: 600 }}>
                {nom} <b style={{ fontVariantNumeric: 'tabular-nums' }}>{n}</b>
              </button>
            ))}
          </div>
          <div style={{ border: '1px solid var(--line,#dde4ec)', borderRadius: 12, overflow: 'auto', maxHeight: 'max(320px, calc(100vh - 330px))' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
              <thead><tr><th style={thS}>Placa</th><th style={thS}>Equipo</th><th style={thS}>Marca / Modelo</th><th style={thS}>Serie</th></tr></thead>
              <tbody>
                {equiposVisibles.length === 0 && <tr><td colSpan={4} style={{ padding: 22, textAlign: 'center', color: 'var(--muted,#64748b)' }}>Sin equipos registrados en esta sede.</td></tr>}
                {equiposVisibles.map(e => (
                  <tr key={e.id}>
                    <td style={{ ...tdS, fontFamily: 'ui-monospace,monospace', fontWeight: 700, color: NAVY }}>{e.codigo || '—'}</td>
                    <td style={tdS}><strong>{e.nombre}</strong>{e.sistema && <><br /><span style={{ fontSize: 11.5, color: 'var(--muted,#64748b)' }}>{e.sistema}</span></>}</td>
                    <td style={{ ...tdS, color: 'var(--muted,#64748b)' }}>{[e.marca, e.modelo].filter(Boolean).join(' ') || '—'}</td>
                    <td style={{ ...tdS, color: 'var(--muted,#64748b)', fontFamily: 'ui-monospace,monospace', fontSize: 12 }}>{e.serie || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      ) : tab === 'incidencias' ? (
        <div style={{ border: '1px solid var(--line,#dde4ec)', borderRadius: 12, overflow: 'auto', maxHeight: 'max(320px, calc(100vh - 300px))' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
            <thead><tr><th style={thS}>N°</th><th style={thS}>Falla</th><th style={thS}>Técnico</th><th style={thS}>Estado</th><th style={thS}>Abierta</th></tr></thead>
            <tbody>
              {tickets.length === 0 && <tr><td colSpan={5} style={{ padding: 22, textAlign: 'center', color: 'var(--muted,#64748b)' }}>Sin incidencias en esta sede.</td></tr>}
              {tickets.map((t, i) => (
                <tr key={t.id || i}>
                  <td style={tdS}><NumInc>{t.numero}</NumInc></td>
                  <td style={tdS}>{t.falla || '—'}</td>
                  <td style={{ ...tdS, color: t.tecnico ? 'inherit' : 'var(--muted-2,#94a3b8)' }}>{t.tecnico || 'Sin asignar'}</td>
                  <td style={tdS}><EstadoChip estado={t.estado} /></td>
                  <td style={{ ...tdS, color: 'var(--muted,#64748b)', whiteSpace: 'nowrap' }}>{fechaCorta(t.abierto_at) || '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div style={{ border: '1px solid var(--line,#dde4ec)', borderRadius: 12, overflow: 'auto', maxHeight: 'max(320px, calc(100vh - 300px))' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
            <thead><tr><th style={thS}>Tipo</th><th style={thS}>Descripción</th><th style={thS}>Técnico</th><th style={thS}>Programado</th><th style={thS}>Estado</th></tr></thead>
            <tbody>
              {mants.length === 0 && <tr><td colSpan={5} style={{ padding: 22, textAlign: 'center', color: 'var(--muted,#64748b)' }}>Sin mantenimientos para esta sede.</td></tr>}
              {mants.map((m, i) => (
                <tr key={m.id || i}>
                  <td style={{ ...tdS, textTransform: 'capitalize' }}>{m.tipo || '—'}</td>
                  <td style={tdS}>{m.descripcion || '—'}</td>
                  <td style={{ ...tdS, color: m.tecnico ? 'inherit' : 'var(--muted-2,#94a3b8)' }}>{m.tecnico || 'Sin asignar'}</td>
                  <td style={{ ...tdS, color: 'var(--muted,#64748b)', whiteSpace: 'nowrap' }}>{fechaCorta(m.programado_para) || '—'}</td>
                  <td style={tdS}>{m.realizado_at
                    ? <span style={{ fontSize: 11.5, fontWeight: 700, color: VERDE }}>● Realizado</span>
                    : <span style={{ fontSize: 11.5, fontWeight: 700, color: '#e0a109' }}>● Pendiente</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
