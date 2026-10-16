// ═══════════════════════════════════════════════════════════════════════════
// INNOMAX PASE — capa de mejoras conmutable por la app del Hub.
//
// «Innomax Pase» no es una pantalla aparte: es una LICENCIA. Cuando la app está
// instalada+activa para la empresa, los módulos que YA existen (Dashboard,
// Catálogos…) muestran estas mejoras; cuando no, quedan exactamente como antes.
// Un before/after gobernado por el switch del hub.
//
// Aquí viven el hook de gating y los componentes reutilizables que cada módulo
// existente inyecta detrás de <PaseGate>.
// ═══════════════════════════════════════════════════════════════════════════

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { apiFetch, asArray, Button, DataTable, Field, useActiveMicroApps } from '../core/shared.jsx';
import { Modal, useDialog } from '../components/ui.jsx';

const SLUG = 'innomax-pase';
const TEAL = '#067a6f';

/** ¿Está «Innomax Pase» activa para la empresa actual? */
export function useInnomaxPase() {
  const slugs = useActiveMicroApps(true);
  return asArray(slugs).includes(SLUG);
}

/** Envuelve una mejora: solo se pinta si la licencia está activa. */
export function PaseGate({ children }) {
  const on = useInnomaxPase();
  return on ? children : null;
}

/** Sello discreto «PASE» (rediseño 2026-08-31): escudo lineal + uppercase 9.5px.
 *  Marca la mejora sin gritar; sustituye a la cinta 🛡️ teal. */
export function PaseRibbon({ children }) {
  return (
    <span title={typeof children === 'string' ? children : 'Mejora de Innomax Pase'}
      style={{ display: 'inline-flex', alignItems: 'center', gap: 5, marginBottom: 8,
        fontSize: 9.5, fontWeight: 800, letterSpacing: '.14em', textTransform: 'uppercase', color: TEAL }}>
      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2"
        strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M12 3l7 3v5c0 4.4-3 8.4-7 10-4-1.6-7-5.6-7-10V6l7-3z" />
      </svg>
      PASE
    </span>
  );
}

const ESTADOS_CERRADOS = ['resuelta', 'resuelto', 'cerrado'];

// ── Gerencia: las 5 preguntas del titular, desde tickets reales ─────────────
export function GerenciaCards({ kpis = {} }) {
  const [tickets, setTickets] = useState([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let alive = true;
    apiFetch('/innomax/tickets?per_page=200')
      .then(r => { if (alive) setTickets(asArray(r?.data || r?.tickets || r)); })
      .catch(() => {})
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, []);

  const cards = useMemo(() => {
    const abiertas = tickets.filter(t => !ESTADOS_CERRADOS.includes(String(t.estado)));
    const sinTecnico = abiertas.filter(t => !String(t.tecnico || '').trim());
    const criticas = abiertas.filter(t => String(t.prioridad) === 'alta');
    const masDemora = abiertas
      .map(t => ({ ...t, dias: t.abierto_at ? Math.floor((Date.now() - new Date(t.abierto_at)) / 86400000) : null }))
      .filter(t => t.dias != null)
      .sort((a, b) => b.dias - a.dias)[0];
    return [
      { q: '¿Incidentes críticos?', v: criticas.length, sub: criticas.length ? 'de prioridad alta abiertos' : 'ninguno abierto', tone: criticas.length ? 'red' : 'ok' },
      { q: '¿Mantenimientos críticos?', v: kpis.incidencias_abiertas ?? abiertas.length, sub: 'incidencias abiertas ahora', tone: (kpis.incidencias_abiertas ?? abiertas.length) ? 'warn' : 'ok' },
      { q: '¿Tickets sin técnico?', v: sinTecnico.length, sub: sinTecnico.length ? 'esperando asignación' : 'todos asignados', tone: sinTecnico.length ? 'warn' : 'ok' },
      { q: 'El que más demora', v: masDemora ? `${masDemora.dias} d` : '—', sub: masDemora ? `${masDemora.numero}` : 'sin abiertos', tone: masDemora && masDemora.dias > 3 ? 'red' : 'neutral' },
    ];
  }, [tickets, kpis]);

  const toneColor = { red: '#dc2626', warn: '#c2780a', ok: '#047857', neutral: 'var(--ink,#0f172a)' };

  return (
    <div className="inx-card" style={{ marginTop: 14 }}>
      <div className="inx-card-head">
        <div className="t">Gerencia — respuestas al instante</div>
        <div className="s">Lo que el titular pregunta por WhatsApp, calculado de los tickets reales.</div>
      </div>
      <PaseRibbon>Mejora de Innomax Pase</PaseRibbon>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(180px,1fr))', gap: 12 }}>
        {cards.map((c, i) => (
          <div key={i} style={{ border: '1px solid var(--line,#dde4ec)', borderRadius: 12, padding: '14px 16px', background: 'var(--panel-2,#f8fafc)' }}>
            <div style={{ fontSize: 12, color: 'var(--muted,#64748b)', fontWeight: 600, marginBottom: 6 }}>{c.q}</div>
            <div style={{ fontSize: 26, fontWeight: 800, lineHeight: 1, color: toneColor[c.tone], fontVariantNumeric: 'tabular-nums' }}>{loading ? '…' : c.v}</div>
            <div style={{ fontSize: 12, color: 'var(--muted,#64748b)', marginTop: 6 }}>{c.sub}</div>
          </div>
        ))}
      </div>
    </div>
  );
}

// ── Técnicos: CRUD real (tabla innomax_tecnicos) ────────────────────────────
function TecnicoModal({ tecnico, onClose, onSaved, say }) {
  const editar = !!tecnico?.id;
  const [form, setForm] = useState({
    nombre: tecnico?.nombre || '', especialidad: tecnico?.especialidad || '',
    telefono: tecnico?.telefono || '', email: tecnico?.email || '',
    disponible: tecnico?.disponible ?? true,
  });
  const [errores, setErrores] = useState({});
  const [saving, setSaving] = useState(false);
  const set = (k, v) => { setForm(f => ({ ...f, [k]: v })); if (errores[k]) setErrores(e => ({ ...e, [k]: '' })); };

  const guardar = async () => {
    // Validación inline, en el campo — no un toast que se va volando.
    const e = {};
    if (!form.nombre.trim()) e.nombre = 'Escribe el nombre del técnico.';
    if (form.email.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email.trim())) e.email = 'Ese correo no parece válido.';
    if (Object.keys(e).length) { setErrores(e); return; }

    setSaving(true);
    try {
      await apiFetch(editar ? `/innomax/tecnicos/${tecnico.id}` : '/innomax/tecnicos', { method: 'POST', body: form });
      say?.(editar ? 'Técnico actualizado.' : 'Técnico agregado.', 'success');
      onSaved();
    } catch (err) { say?.(err.message || 'No se pudo guardar.', 'danger'); }
    finally { setSaving(false); }
  };

  const enterGuarda = (ev) => { if (ev.key === 'Enter') { ev.preventDefault(); guardar(); } };

  return (
    <Modal
      open
      title={editar ? `Editar a ${tecnico.nombre}` : 'Nuevo técnico'}
      onClose={onClose}
      footer={<>
        <Button size="sm" onClick={onClose}>Cancelar</Button>
        <Button size="sm" variant="primary" onClick={guardar} disabled={saving}>{saving ? 'Guardando…' : (editar ? 'Guardar cambios' : 'Agregar técnico')}</Button>
      </>}
    >
      <div style={{ display: 'grid', gap: 14 }}>
        <Field label="Nombre *" error={errores.nombre}>
          <input autoFocus value={form.nombre} maxLength={120} placeholder="Ej. Juan Paredes"
            onChange={ev => set('nombre', ev.target.value)} onKeyDown={enterGuarda} />
        </Field>
        <Field label="Especialidad" hint="CCTV, alarmas, control de acceso, redes…">
          <input value={form.especialidad} maxLength={120} placeholder="Ej. CCTV"
            onChange={ev => set('especialidad', ev.target.value)} onKeyDown={enterGuarda} />
        </Field>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 14 }}>
          <Field label="Celular / WhatsApp">
            <input value={form.telefono} maxLength={30} placeholder="Ej. 987654321"
              onChange={ev => set('telefono', ev.target.value)} onKeyDown={enterGuarda} />
          </Field>
          <Field label="Correo" error={errores.email}>
            <input type="email" value={form.email} maxLength={160} placeholder="tecnico@correo.com"
              onChange={ev => set('email', ev.target.value)} onKeyDown={enterGuarda} />
          </Field>
        </div>
        <label style={{ display: 'inline-flex', alignItems: 'center', gap: 9, fontSize: 13.5, fontWeight: 600, cursor: 'pointer' }}>
          <input type="checkbox" checked={form.disponible} onChange={ev => set('disponible', ev.target.checked)}
            style={{ width: 17, height: 17, accentColor: TEAL }} />
          Disponible para tomar tickets
        </label>
      </div>
    </Modal>
  );
}

/** Exporta el catálogo a CSV (separador «;»: es el que Excel es-PE abre en columnas). */
function exportarTecnicosCsv(items) {
  const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const filas = [
    ['Nombre', 'Especialidad', 'Celular', 'Correo', 'Disponible', 'Tickets abiertos'],
    ...items.map(t => [t.nombre, t.especialidad || '', t.telefono || '', t.email || '', t.disponible ? 'Sí' : 'No', t.abiertos || 0]),
  ];
  const csv = '\ufeff' + filas.map(f => f.map(esc).join(';')).join('\r\n');
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url; a.download = `Tecnicos_${new Date().toISOString().slice(0, 10)}.csv`;
  document.body.appendChild(a); a.click(); a.remove();
  URL.revokeObjectURL(url);
}

export function TecnicosCrud({ say, titulo }) {
  const { dialog, dialogEl } = useDialog();
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [modal, setModal] = useState(null);         // {} nuevo · {id…} editar · null cerrado
  const [importando, setImportando] = useState(false);

  const cargar = useCallback(async () => {
    setLoading(true);
    try {
      const r = await apiFetch('/innomax/tecnicos');
      setItems(asArray(r?.items || r));
    } catch (e) { say?.(e.message || 'No se pudieron cargar los técnicos.', 'danger'); }
    finally { setLoading(false); }
  }, [say]);
  useEffect(() => { cargar(); }, [cargar]);

  const eliminar = async (t) => {
    const ok = await dialog.confirm({ title: `¿Eliminar a ${t.nombre}?`, text: 'Si tiene tickets en su historial se dará de baja (conserva el historial) en vez de borrarse.', danger: true });
    if (!ok) return;
    try {
      const r = await apiFetch(`/innomax/tecnicos/${t.id}`, { method: 'DELETE' });
      say?.(r?.message || 'Listo.', 'success'); cargar();
    } catch (e) {
      const baja = await dialog.confirm({ title: 'Tiene tickets asociados', text: `${e.message} ¿Darlo de baja?` });
      if (baja) { try { await apiFetch(`/innomax/tecnicos/${t.id}?desactivar=1`, { method: 'DELETE' }); say?.('Técnico dado de baja.', 'success'); cargar(); } catch (e2) { say?.(e2.message, 'danger'); } }
    }
  };

  const toggleDisp = async (t) => {
    try { await apiFetch(`/innomax/tecnicos/${t.id}`, { method: 'POST', body: { disponible: !t.disponible } }); cargar(); }
    catch (e) { say?.(e.message, 'danger'); }
  };

  const importar = async (ev) => {
    const archivo = ev.target.files?.[0];
    ev.target.value = '';   // permitir re-subir el mismo archivo corregido
    if (!archivo) return;
    setImportando(true);
    try {
      const fd = new FormData();
      fd.append('file', archivo);
      const r = await apiFetch('/innomax/tecnicos/importar', { method: 'POST', body: fd });
      say?.(r?.message || 'Importación completada.', r?.errores_total ? 'warning' : 'success');
      if (r?.errores?.length) {
        await dialog.alert({ icon: '⚠️', title: `${r.errores_total} fila(s) con error`,
          text: r.errores.slice(0, 8).map(x => `Fila ${x.fila}: ${x.error}`).join('\n') + (r.errores_total > 8 ? '\n…' : '') });
      }
      cargar();
    } catch (e) { say?.(e.message || 'No se pudo importar.', 'danger'); }
    finally { setImportando(false); }
  };

  const libres = items.filter(t => t.disponible && !t.abiertos).length;

  const columnas = [
    { key: 'nombre', label: 'Técnico', width: '30%', render: t => (
      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 9 }}>
        <span style={{ width: 30, height: 30, borderRadius: 999, background: 'var(--panel-2,#f0f4f4)', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', fontWeight: 800, fontSize: 11.5, color: TEAL, flex: 'none' }}>
          {String(t.nombre).split(/\s+/).map(w => w[0]).slice(0, 2).join('').toUpperCase()}
        </span>
        <span><strong style={{ display: 'block' }}>{t.nombre}</strong>
          {t.especialidad && <small style={{ color: 'var(--muted,#64748b)' }}>{t.especialidad}</small>}</span>
      </span>
    ) },
    { key: 'contacto', label: 'Contacto', width: '26%', render: t =>
      [t.telefono, t.email].filter(Boolean).join(' · ') || <span style={{ color: 'var(--muted,#94a3b8)' }}>—</span> },
    { key: 'disponible', label: 'Disponibilidad', width: '18%', render: t => (
      <button type="button" onClick={() => toggleDisp(t)} title="Cambiar disponibilidad"
        style={{ cursor: 'pointer', border: 0, borderRadius: 999, padding: '3px 11px', fontSize: 11.5, fontWeight: 700,
          background: t.disponible ? 'rgba(0,166,81,.12)' : 'var(--panel-2,#f0f4f4)', color: t.disponible ? '#047857' : 'var(--muted,#64748b)' }}>
        {t.disponible ? '● Disponible' : '○ Ocupado'}
      </button>
    ) },
    { key: 'abiertos', label: 'Abiertos', width: '10%', render: t =>
      <strong style={{ fontVariantNumeric: 'tabular-nums', color: t.abiertos ? '#c2780a' : 'var(--muted,#64748b)' }}>{t.abiertos || 0}</strong> },
    { key: 'acciones', label: '', width: '16%', render: t => (
      <span style={{ display: 'inline-flex', gap: 6, justifyContent: 'flex-end', width: '100%' }}>
        <Button size="sm" onClick={() => setModal(t)}>Editar</Button>
        <Button size="sm" variant="danger" onClick={() => eliminar(t)}>Eliminar</Button>
      </span>
    ) },
  ];

  return (
    <div>
      {dialogEl}
      {modal && <TecnicoModal tecnico={modal} say={say} onClose={() => setModal(null)} onSaved={() => { setModal(null); cargar(); }} />}

      {/* UNA sola fila: identidad a la izquierda, acciones a la derecha.
          El plural se escribe bien (1 técnico / 2 técnicos) y Exportar solo
          existe cuando hay qué exportar. */}
      <div style={{ display: 'flex', gap: 10, alignItems: 'center', marginBottom: 14, flexWrap: 'wrap' }}>
        {titulo && <h2 style={{ margin: 0, fontSize: 18, fontWeight: 800, letterSpacing: '-.015em' }}>{titulo}</h2>}
        <PaseRibbon>Mejora de Innomax Pase</PaseRibbon>
        <span style={{ fontSize: 12.5, color: 'var(--muted,#64748b)', fontVariantNumeric: 'tabular-nums' }}>
          {loading ? 'Cargando…' : items.length === 0 ? null
            : `${items.length} ${items.length === 1 ? 'técnico' : 'técnicos'} · ${libres} libre${libres === 1 ? '' : 's'}`}
        </span>
        <span style={{ flex: 1 }} />
        <label title="CSV o Excel con columnas: nombre, especialidad, celular, correo, disponible" style={{
          display: 'inline-flex', alignItems: 'center', gap: 6, height: 30, padding: '0 12px', borderRadius: 9,
          border: '1.5px solid var(--line,#dde4ec)', background: 'var(--panel,#fff)', color: 'var(--text-2,#334155)',
          fontWeight: 600, fontSize: 12.5, cursor: importando ? 'wait' : 'pointer', opacity: importando ? 0.6 : 1 }}>
          {importando ? 'Importando…' : '⬆ Importar'}
          <input type="file" accept=".csv,.xlsx,.txt" style={{ display: 'none' }} disabled={importando} onChange={importar} />
        </label>
        {items.length > 0 && <Button size="sm" onClick={() => exportarTecnicosCsv(items)}>⬇ Exportar</Button>}
        <Button size="sm" onClick={cargar} disabled={loading} title="Actualizar">↻</Button>
        <Button size="sm" variant="primary" onClick={() => setModal({})}>＋ Nuevo técnico</Button>
      </div>

      {!loading && items.length === 0 ? (
        <div style={{ padding: '44px 24px', textAlign: 'center', border: '1px dashed var(--line,#dde4ec)', borderRadius: 14 }}>
          <svg width="34" height="34" viewBox="0 0 24 24" fill="none" stroke="var(--muted-2,#94a3b8)" strokeWidth="1.6"
            strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ marginBottom: 10 }}>
            <circle cx="12" cy="8" r="4" /><path d="M4 21v-1a7 7 0 0 1 14 0v1" />
          </svg>
          <div style={{ fontWeight: 750, fontSize: 15, marginBottom: 4 }}>Tu equipo de campo, en un solo lugar</div>
          <p style={{ margin: '0 0 16px', fontSize: 13, color: 'var(--muted,#64748b)', maxWidth: 380, marginLeft: 'auto', marginRight: 'auto' }}>
            Alta con especialidad y contacto, disponibilidad al día y la carga de tickets de cada uno.
          </p>
          <div style={{ display: 'flex', gap: 8, justifyContent: 'center', flexWrap: 'wrap' }}>
            <Button variant="primary" onClick={() => setModal({})}>＋ Agregar el primero</Button>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '8px 14px', borderRadius: 9,
              border: '1.5px solid var(--line,#dde4ec)', background: 'var(--panel,#fff)', fontWeight: 600, fontSize: 13, cursor: 'pointer' }}>
              ⬆ Importar mi lista
              <input type="file" accept=".csv,.xlsx,.txt" style={{ display: 'none' }} onChange={importar} />
            </label>
          </div>
        </div>
      ) : (
        <DataTable
          movil={{ tituloCol: 'nombre', subCol: 'contacto', valorCol: 'abiertos', valorEtiqueta: 'abiertos', bordeCol: 'disponible' }} rows={items} columns={columnas} pageSize={10} pageSizeOptions={[10, 25, 50]} searchable sizeInFooter />
      )}
    </div>
  );
}

// ── Analítica en vivo (pestaña Tiempos de Reportes) ─────────────────────────
export function AnaliticaPase() {
  const [d, setD] = useState(null);
  useEffect(() => {
    let alive = true;
    apiFetch('/innomax/analitica').then(r => { if (alive) setD(r); }).catch(() => {});
    return () => { alive = false; };
  }, []);
  if (!d) return null;

  const pri = d.horas_por_prioridad || {};
  const demoras = asArray(d.top_demoras);
  const carga = asArray(d.carga_por_tecnico);

  return (
    <div className="inx-card" style={{ marginTop: 14 }}>
      <div className="inx-card-head">
        <div className="t">🛡️ En vivo — lo abierto que más espera</div>
        <div className="s">Sobre TODO el historial, sin filtro de fechas: lo que duele hoy, no lo del periodo.</div>
      </div>
      <PaseRibbon>Mejora de Innomax Pase</PaseRibbon>

      {Object.keys(pri).length > 0 && (
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 12 }}>
          {Object.entries(pri).map(([k, v]) => (
            <span key={k} style={{ fontSize: 12, fontWeight: 700, padding: '4px 11px', borderRadius: 999,
              background: 'var(--panel-2,#f4f7fa)', border: '1px solid var(--line,#dde4ec)' }}>
              {k}: {v.horas_promedio} h promedio <span style={{ color: 'var(--muted,#64748b)', fontWeight: 400 }}>({v.n} resueltas)</span>
            </span>
          ))}
        </div>
      )}

      {demoras.length === 0 ? (
        <p className="muted" style={{ fontSize: 13 }}>No hay incidencias abiertas esperando. 🎉</p>
      ) : (
        <table className="std-table" style={{ width: '100%' }}>
          <thead><tr><th>N°</th><th>Falla</th><th>Prioridad</th><th>Técnico</th><th style={{ textAlign: 'right' }}>Días abierta</th></tr></thead>
          <tbody>
            {demoras.map((t, i) => (
              <tr key={i}>
                <td style={{ fontFamily: 'ui-monospace,monospace', fontWeight: 700 }}>{t.numero}</td>
                <td>{t.falla || '—'}</td>
                <td>{t.prioridad || '—'}</td>
                <td style={{ color: t.tecnico ? 'inherit' : 'var(--muted,#94a3b8)' }}>{t.tecnico || 'sin asignar'}</td>
                <td style={{ textAlign: 'right', fontWeight: 750, color: t.dias > 3 ? '#dc2626' : 'inherit', fontVariantNumeric: 'tabular-nums' }}>{t.dias}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {carga.length > 0 && (
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 12 }}>
          {carga.map((c, i) => (
            <span key={i} style={{ fontSize: 12, fontWeight: 600, padding: '4px 11px', borderRadius: 999,
              background: 'rgba(109,52,184,.08)', color: '#6d34b8', border: '1px solid rgba(109,52,184,.25)' }}>
              👷 {c.tecnico}: <b>{c.abiertos}</b> abiertas
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

// ── Página «Técnicos» (ítem de sidebar gateado por la licencia) ─────────────
// El ítem del menú lleva microapp:'innomax-pase', así que esta vista solo es
// alcanzable con la app activa; aun así TecnicosCrud degrada con gracia si el
// backend no está migrado.
// La programación vive en OperacionView (comparte helpers de la agenda); se
// carga DIFERIDA para que este módulo —que importan Dashboard e Incidencias—
// no arrastre esas 3 mil líneas a sus chunks.
const ProgramacionTecnicos = React.lazy(() =>
  import('./InnomaxOperacionView.jsx').then(m => ({ default: m.InnomaxProgramacionTecnicos })));

export function InnomaxTecnicosView({ toast: toastProp }) {
  const [tab, setTab] = useState('equipo');
  return (
    <section className="panel span-12 inx">
      <div className="cash-tabs" style={{ marginTop: 0, marginBottom: 14 }}>
        <button type="button" className={tab === 'equipo' ? 'active' : ''} onClick={() => setTab('equipo')}>Equipo</button>
        <button type="button" className={tab === 'programacion' ? 'active' : ''} onClick={() => setTab('programacion')}>Programación</button>
      </div>
      {tab === 'equipo' && <TecnicosCrud say={toastProp} titulo="Técnicos" />}
      {tab === 'programacion' && (
        <React.Suspense fallback={<p className="muted" style={{ padding: 18 }}>Cargando la programación…</p>}>
          <ProgramacionTecnicos />
        </React.Suspense>
      )}
    </section>
  );
}
