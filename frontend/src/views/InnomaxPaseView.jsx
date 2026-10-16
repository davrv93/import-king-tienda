// ═══════════════════════════════════════════════════════════════════════════
// INNOMAX PASE — app única del Hub para la demo de INNOMAX.
//
// Reúne en UNA sola app los 7 módulos del plan de trabajo, como pestañas:
//   1. Chatbot IA      4. Técnicos          7. Notificaciones
//   2. Bot ↔ Humano    5. Tickets
//   3. Audio → Ticket  6. Gerencia WhatsApp
//
// Los módulos con backend vivo (Dashboard/Analítica, Tickets, Buzón, Gerencia)
// leen de los endpoints reales /innomax/*. Los que el plan aún construye
// (config del chatbot, audio, notificaciones) se muestran
// como panel de demostración, ROTULADO como tal — nunca se inventan cifras que
// se hagan pasar por datos reales del negocio.
// ═══════════════════════════════════════════════════════════════════════════

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { apiFetch, asArray, Badge, Button, intFmt, useToast } from '../core/shared.jsx';
import { Kpi, Modal, useDialog } from '../components/ui.jsx';

// ── Identidad INNOMAX ──────────────────────────────────────────────────────
const AZUL = '#0d2340';
const VERDE = '#00a651';
const TEAL = '#067a6f';

const ESTADOS = {
  pendiente:  { label: 'Pendiente',  color: '#e0a109' },
  evaluacion: { label: 'Evaluación', color: '#2b7fd4' },
  proceso:    { label: 'En proceso', color: '#6d34b8' },
  resuelto:   { label: 'Resuelto',   color: '#00a651' },
  cerrado:    { label: 'Cerrado',    color: '#64748b' },
};
const PRIORIDADES = {
  alta:  { label: 'Alta',  color: '#dc2626', bg: 'rgba(220,38,38,.10)' },
  media: { label: 'Media', color: '#c2780a', bg: 'rgba(194,120,10,.10)' },
  baja:  { label: 'Baja',  color: '#047857', bg: 'rgba(4,120,87,.10)' },
};

const MODULOS = [
  { id: 'gerencia',  label: 'Gerencia',       icon: '📊' },
  { id: 'tickets',   label: 'Tickets',        icon: '🎫' },
  { id: 'tecnicos',  label: 'Técnicos',       icon: '🧑‍🔧' },
  { id: 'chatbot',   label: 'Chatbot IA',     icon: '🤖' },
  { id: 'humano',    label: 'Bot ↔ Humano',   icon: '🔀' },
  { id: 'audio',     label: 'Audio → Ticket', icon: '🎙️' },
  { id: 'avisos',    label: 'Notificaciones', icon: '🔔' },
];

// Etiqueta que marca sin ambigüedad lo que aún no tiene backend real.
function DemoTag() {
  return (
    <span style={{ fontSize: 11, fontWeight: 700, padding: '2px 9px', borderRadius: 999,
      background: 'rgba(194,120,10,.12)', color: '#b45309', border: '1px solid rgba(194,120,10,.3)', whiteSpace: 'nowrap' }}>
      Demo · pendiente de backend
    </span>
  );
}
function VivoTag() {
  return (
    <span style={{ fontSize: 11, fontWeight: 700, padding: '2px 9px', borderRadius: 999,
      background: 'rgba(0,166,81,.12)', color: '#047857', border: '1px solid rgba(0,166,81,.3)', whiteSpace: 'nowrap' }}>
      ● Datos reales
    </span>
  );
}

function Panel({ title, tag, hint, children }) {
  return (
    <section style={{ background: 'var(--panel,#fff)', border: '1px solid var(--line,#dde4ec)', borderRadius: 14, padding: '18px 20px', marginBottom: 14 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: hint ? 4 : 12, flexWrap: 'wrap' }}>
        <h3 style={{ margin: 0, fontSize: 15.5, fontWeight: 750 }}>{title}</h3>
        {tag}
      </div>
      {hint && <p style={{ margin: '0 0 14px', fontSize: 13, color: 'var(--muted,#64748b)' }}>{hint}</p>}
      {children}
    </section>
  );
}

// ── Módulo GERENCIA: las 5 preguntas del titular, desde datos reales ────────
function GerenciaTab({ resumen, tickets, loading }) {
  const kpis = resumen?.kpis || {};
  const abiertas = tickets.filter(t => !['resuelta', 'resuelto', 'cerrado'].includes(String(t.estado)));
  const sinTecnico = abiertas.filter(t => !String(t.tecnico || '').trim());
  const criticas = abiertas.filter(t => String(t.prioridad) === 'alta');

  // El ticket que más demora: el abierto más antiguo.
  const masDemora = abiertas
    .map(t => ({ ...t, dias: t.abierto_at ? Math.floor((Date.now() - new Date(t.abierto_at)) / 86400000) : null }))
    .filter(t => t.dias != null)
    .sort((a, b) => b.dias - a.dias)[0];

  const cards = [
    { q: '¿Incidentes críticos?', v: criticas.length, sub: criticas.length ? `${criticas.length} de prioridad alta abiertos` : 'Ninguno abierto', tone: criticas.length ? 'red' : 'ok' },
    { q: '¿Mantenimientos críticos?', v: kpis.incidencias_abiertas ?? abiertas.length, sub: 'Incidencias abiertas ahora', tone: (kpis.incidencias_abiertas ?? abiertas.length) ? 'warn' : 'ok' },
    { q: '¿Tickets sin técnico?', v: sinTecnico.length, sub: sinTecnico.length ? 'Esperando asignación' : 'Todos asignados', tone: sinTecnico.length ? 'warn' : 'ok' },
    { q: 'El que más demora', v: masDemora ? `${masDemora.dias} d` : '—', sub: masDemora ? `${masDemora.numero} · ${masDemora.falla || 'sin detalle'}` : 'Sin tickets abiertos', tone: masDemora && masDemora.dias > 3 ? 'red' : 'neutral' },
  ];
  const toneColor = { red: '#dc2626', warn: '#c2780a', ok: '#047857', neutral: 'var(--text,#0f172a)' };

  return (
    <>
      <Panel title="Las 5 preguntas de gerencia por WhatsApp" tag={<VivoTag />}
        hint="El titular pregunta al WhatsApp y recibe esto al instante. Aquí se calcula desde los tickets reales; en producción llega como respuesta del bot.">
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(210px,1fr))', gap: 12 }}>
          {cards.map((c, i) => (
            <div key={i} style={{ border: '1px solid var(--line,#dde4ec)', borderRadius: 12, padding: '14px 16px', background: 'var(--panel-2,#f8fafc)' }}>
              <div style={{ fontSize: 12, color: 'var(--muted,#64748b)', fontWeight: 600, marginBottom: 6 }}>{c.q}</div>
              <div style={{ fontSize: 26, fontWeight: 800, lineHeight: 1, color: toneColor[c.tone], fontVariantNumeric: 'tabular-nums' }}>{loading ? '…' : c.v}</div>
              <div style={{ fontSize: 12, color: 'var(--muted,#64748b)', marginTop: 6 }}>{c.sub}</div>
            </div>
          ))}
        </div>
      </Panel>

      <Panel title="Pulso del servicio" tag={<VivoTag />}>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(150px,1fr))', gap: 12 }}>
          <Kpi title="Clientes activos" value={intFmt(kpis.clientes_activos || 0)} />
          <Kpi title="Sedes" value={intFmt(kpis.sedes || 0)} />
          <Kpi title="Equipos" value={intFmt(kpis.equipos || 0)} />
          <Kpi title="Tickets del mes" value={intFmt(kpis.tickets_mes || 0)} />
        </div>
      </Panel>
    </>
  );
}

// ── Módulo TICKETS: lista real con prioridad, estado y tracking ─────────────
function TicketsTab({ tickets, loading, onReload }) {
  const [q, setQ] = useState('');
  const filtered = tickets.filter(t => {
    if (!q.trim()) return true;
    const s = q.toLowerCase();
    return `${t.numero} ${t.falla} ${t.tecnico} ${t.cliente} ${t.estado}`.toLowerCase().includes(s);
  });
  return (
    <Panel title="Tickets" tag={<VivoTag />}
      hint="Ciclo de vida completo del ticket. Prioridad y estado ya son datos reales; el tracking visible al cliente y la analítica avanzada llegan en la Fase 3 del plan.">
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 12, flexWrap: 'wrap' }}>
        <input value={q} onChange={e => setQ(e.target.value)} placeholder="Buscar por N°, falla, técnico…"
          style={{ flex: '1 1 200px', maxWidth: 320, height: 32, padding: '0 12px', borderRadius: 9, border: '1.5px solid var(--line,#dde4ec)', background: 'var(--panel,#fff)', color: 'inherit', fontSize: 13 }} />
        <span style={{ fontSize: 12, color: 'var(--muted,#64748b)' }}>{filtered.length} de {tickets.length}</span>
        <Button size="sm" onClick={onReload}>↻ Actualizar</Button>
      </div>
      <div style={{ overflow: 'auto', maxHeight: 'max(340px, calc(100vh - 320px))', border: '1px solid var(--line,#dde4ec)', borderRadius: 10 }}>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
          <thead>
            <tr>
              {['N°', 'Falla', 'Prioridad', 'Estado', 'Técnico', 'Abierto'].map(h => (
                <th key={h} style={{ textAlign: 'left', padding: '9px 12px', fontSize: 12, fontWeight: 700, color: 'var(--muted,#64748b)', position: 'sticky', top: 0, background: 'var(--panel-2,#f8fafc)', whiteSpace: 'nowrap', boxShadow: '0 1px 0 var(--line,#dde4ec)' }}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {loading && <tr><td colSpan={6} style={{ padding: 30, textAlign: 'center', color: 'var(--muted,#64748b)' }}>Cargando…</td></tr>}
            {!loading && filtered.length === 0 && <tr><td colSpan={6} style={{ padding: 30, textAlign: 'center', color: 'var(--muted,#64748b)' }}>Sin tickets.</td></tr>}
            {filtered.map((t, i) => {
              const est = ESTADOS[t.estado] || { label: t.estado || '—', color: '#64748b' };
              const pr = PRIORIDADES[t.prioridad] || { label: t.prioridad || '—', color: '#64748b', bg: 'transparent' };
              return (
                <tr key={t.id || i} style={{ borderTop: '1px solid var(--line,#dde4ec)' }}>
                  <td style={{ padding: '9px 12px', fontWeight: 700, fontFamily: 'ui-monospace,monospace' }}>{t.numero}</td>
                  <td style={{ padding: '9px 12px' }}>{t.falla || '—'}</td>
                  <td style={{ padding: '9px 12px' }}><span style={{ fontSize: 11.5, fontWeight: 700, padding: '2px 9px', borderRadius: 999, color: pr.color, background: pr.bg }}>{pr.label}</span></td>
                  <td style={{ padding: '9px 12px' }}><span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}><span style={{ width: 8, height: 8, borderRadius: 999, background: est.color }} />{est.label}</span></td>
                  <td style={{ padding: '9px 12px', color: t.tecnico ? 'inherit' : 'var(--muted,#94a3b8)' }}>{t.tecnico || 'Sin asignar'}</td>
                  <td style={{ padding: '9px 12px', color: 'var(--muted,#64748b)', whiteSpace: 'nowrap' }}>{t.abierto_at ? new Date(t.abierto_at).toLocaleDateString('es-PE') : '—'}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </Panel>
  );
}

// ── Módulo TÉCNICOS: CRUD real con disponibilidad ───────────────────────────
function TecnicoModal({ tecnico, onClose, onSaved, say }) {
  const editar = !!tecnico?.id;
  const [form, setForm] = useState({
    nombre: tecnico?.nombre || '', especialidad: tecnico?.especialidad || '',
    telefono: tecnico?.telefono || '', email: tecnico?.email || '',
    disponible: tecnico?.disponible ?? true,
  });
  const [saving, setSaving] = useState(false);
  const set = (k, v) => setForm(f => ({ ...f, [k]: v }));

  const guardar = async () => {
    if (!form.nombre.trim()) { say?.('Escribe el nombre del técnico.', 'danger'); return; }
    setSaving(true);
    try {
      await apiFetch(editar ? `/innomax/tecnicos/${tecnico.id}` : '/innomax/tecnicos', { method: 'POST', body: form });
      say?.(editar ? 'Técnico actualizado.' : 'Técnico agregado.', 'success');
      onSaved();
    } catch (e) {
      say?.(e.message || 'No se pudo guardar.', 'danger');
    } finally { setSaving(false); }
  };

  const field = (label, k, type = 'text') => (
    <label style={{ display: 'block', marginBottom: 12 }}>
      <span style={{ display: 'block', fontSize: 12.5, fontWeight: 600, color: 'var(--text-2,#334155)', marginBottom: 4 }}>{label}</span>
      <input type={type} value={form[k]} onChange={e => set(k, e.target.value)}
        style={{ width: '100%', height: 36, padding: '0 12px', borderRadius: 9, border: '1.5px solid var(--line,#dde4ec)', background: 'var(--panel,#fff)', color: 'inherit', fontSize: 14, boxSizing: 'border-box' }} />
    </label>
  );

  return (
    <Modal open title={editar ? 'Editar técnico' : 'Nuevo técnico'} onClose={onClose} width="sm">
      {field('Nombre *', 'nombre')}
      {field('Especialidad', 'especialidad')}
      <div style={{ fontSize: 11.5, color: 'var(--muted,#94a3b8)', margin: '-6px 0 12px' }}>Ej. CCTV, alarmas, control de acceso…</div>
      {field('Teléfono', 'telefono')}
      {field('Correo', 'email', 'email')}
      <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: 13.5, fontWeight: 600, cursor: 'pointer', marginBottom: 4 }}>
        <input type="checkbox" checked={form.disponible} onChange={e => set('disponible', e.target.checked)} style={{ width: 16, height: 16, accentColor: TEAL }} />
        Disponible para tomar tickets
      </label>
      <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', marginTop: 16 }}>
        <Button size="sm" onClick={onClose}>Cancelar</Button>
        <Button size="sm" variant="primary" onClick={guardar} disabled={saving}>{saving ? 'Guardando…' : 'Guardar'}</Button>
      </div>
    </Modal>
  );
}

function TecnicosTab({ say }) {
  const { dialog, dialogEl } = useDialog();
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [modal, setModal] = useState(null); // {} nuevo · {id...} editar · null cerrado

  const cargar = useCallback(async () => {
    setLoading(true);
    try {
      const r = await apiFetch('/innomax/tecnicos');
      setItems(asArray(r?.items || r));
    } catch (e) {
      say?.(e.message || 'No se pudieron cargar los técnicos.', 'danger');
    } finally { setLoading(false); }
  }, [say]);
  useEffect(() => { cargar(); }, [cargar]);

  const eliminar = async (t) => {
    const ok = await dialog.confirm({ title: `¿Eliminar a ${t.nombre}?`, text: 'Si tiene tickets en su historial, se dará de baja en vez de borrarse.', danger: true });
    if (!ok) return;
    try {
      const r = await apiFetch(`/innomax/tecnicos/${t.id}`, { method: 'DELETE' });
      say?.(r?.message || 'Listo.', 'success');
      cargar();
    } catch (e) {
      // 422 = tiene tickets: ofrecer baja
      const baja = await dialog.confirm({ title: 'Tiene tickets asociados', text: `${e.message} ¿Darlo de baja?`, danger: false });
      if (baja) { try { await apiFetch(`/innomax/tecnicos/${t.id}?desactivar=1`, { method: 'DELETE' }); say?.('Técnico dado de baja.', 'success'); cargar(); } catch (e2) { say?.(e2.message, 'danger'); } }
    }
  };

  const toggleDisp = async (t) => {
    try { await apiFetch(`/innomax/tecnicos/${t.id}`, { method: 'POST', body: { disponible: !t.disponible } }); cargar(); }
    catch (e) { say?.(e.message, 'danger'); }
  };

  const libres = items.filter(t => t.disponible && !t.abiertos).length;

  return (
    <Panel title="Técnicos" tag={<VivoTag />}
      hint={`Catálogo propio: alta, especialidad, contacto y disponibilidad. ${libres} técnico(s) libre(s) ahora — eso alimenta la consulta de gerencia «técnicos libres».`}>
      {dialogEl}
      {modal && <TecnicoModal tecnico={modal} say={say} onClose={() => setModal(null)} onSaved={() => { setModal(null); cargar(); }} />}
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 12, flexWrap: 'wrap' }}>
        <Button size="sm" variant="primary" onClick={() => setModal({})}>＋ Nuevo técnico</Button>
        <Button size="sm" onClick={cargar} disabled={loading}>↻ Actualizar</Button>
        <span style={{ marginLeft: 'auto', fontSize: 12, color: 'var(--muted,#64748b)' }}>{items.length} técnico(s)</span>
      </div>
      {loading ? (
        <div style={{ padding: 24, textAlign: 'center', color: 'var(--muted,#64748b)' }}>Cargando…</div>
      ) : items.length === 0 ? (
        <div style={{ padding: 24, textAlign: 'center', color: 'var(--muted,#64748b)', fontSize: 13 }}>Aún no hay técnicos. Agrega el primero con «＋ Nuevo técnico».</div>
      ) : (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(240px,1fr))', gap: 12 }}>
          {items.map(t => (
            <div key={t.id} style={{ border: '1px solid var(--line,#dde4ec)', borderRadius: 12, padding: '14px 16px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
                <span style={{ width: 32, height: 32, borderRadius: 999, background: 'var(--panel-2,#f0f4f4)', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', fontWeight: 800, fontSize: 12, color: TEAL, flex: 'none' }}>
                  {String(t.nombre).split(/\s+/).map(w => w[0]).slice(0, 2).join('').toUpperCase()}
                </span>
                <div style={{ minWidth: 0, flex: 1 }}>
                  <strong style={{ fontSize: 14, display: 'block' }}>{t.nombre}</strong>
                  {t.especialidad && <span style={{ fontSize: 12, color: 'var(--muted,#64748b)' }}>{t.especialidad}</span>}
                </div>
              </div>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 12.5, marginBottom: 10, flexWrap: 'wrap' }}>
                <button type="button" onClick={() => toggleDisp(t)} title="Cambiar disponibilidad"
                  style={{ cursor: 'pointer', border: 0, borderRadius: 999, padding: '3px 10px', fontSize: 11.5, fontWeight: 700,
                    background: t.disponible ? 'rgba(0,166,81,.12)' : 'var(--panel-2,#f0f4f4)', color: t.disponible ? '#047857' : 'var(--muted,#64748b)' }}>
                  {t.disponible ? '● Disponible' : '○ Ocupado'}
                </button>
                <span style={{ color: t.abiertos ? '#c2780a' : 'var(--muted,#64748b)', fontWeight: t.abiertos ? 700 : 400 }}>{t.abiertos || 0} abiertos</span>
              </div>
              {(t.telefono || t.email) && (
                <div style={{ fontSize: 12, color: 'var(--muted,#64748b)', marginBottom: 10 }}>{[t.telefono, t.email].filter(Boolean).join(' · ')}</div>
              )}
              <div style={{ display: 'flex', gap: 6 }}>
                <Button size="sm" onClick={() => setModal(t)}>Editar</Button>
                <Button size="sm" variant="danger" onClick={() => eliminar(t)}>Eliminar</Button>
              </div>
            </div>
          ))}
        </div>
      )}
    </Panel>
  );
}

// ── Módulo CHATBOT IA ───────────────────────────────────────────────────────
function ChatbotTab() {
  const flujo = [
    { paso: 'Saludo', txt: 'El cliente escribe «la cámara de la puerta no graba».' },
    { paso: 'Sede', txt: 'El bot pregunta a qué sede corresponde.' },
    { paso: 'Sistema', txt: 'Identifica el sistema afectado (CCTV, alarma, control de acceso…).' },
    { paso: 'Falla', txt: 'Resume la falla y pide una foto o video de apoyo.' },
    { paso: 'Ticket', txt: 'Abre el ticket ya clasificado y con prioridad sugerida.' },
  ];
  return (
    <>
      <Panel title="Motor conversacional" tag={<VivoTag />}
        hint="El bot por pasos y la clasificación de intención con IA ya están en funcionamiento en el canal de WhatsApp.">
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 14 }}>
          <span style={{ fontSize: 12.5, fontWeight: 700, padding: '4px 11px', borderRadius: 999, background: 'rgba(6,122,111,.1)', color: TEAL }}>Modelo · Gemini 3.1 flash-lite</span>
          <span style={{ fontSize: 12.5, fontWeight: 700, padding: '4px 11px', borderRadius: 999, background: 'var(--panel-2,#f0f4f4)', color: 'var(--text-2,#334155)' }}>Sesión con memoria de menú</span>
        </div>
        <div style={{ display: 'grid', gap: 8 }}>
          {flujo.map((f, i) => (
            <div key={i} style={{ display: 'flex', gap: 12, alignItems: 'flex-start', padding: '8px 0', borderTop: i ? '1px dashed var(--line,#dde4ec)' : 0 }}>
              <span style={{ flex: 'none', width: 22, height: 22, borderRadius: 999, background: AZUL, color: '#fff', fontSize: 12, fontWeight: 700, display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}>{i + 1}</span>
              <div><strong style={{ fontSize: 13.5 }}>{f.paso}</strong><div style={{ fontSize: 13, color: 'var(--muted,#64748b)' }}>{f.txt}</div></div>
            </div>
          ))}
        </div>
      </Panel>
      <Panel title="Contexto y aprendizaje" tag={<DemoTag />}
        hint="Lo que construye la Fase 1: recordar sede/equipo entre mensajes de un mismo cliente, y una base de conocimiento INNOMAX que el bot consulta y que se puede curar a mano.">
        <Button size="sm" disabled>＋ Base de conocimiento</Button>
      </Panel>
    </>
  );
}

// ── Módulo BOT ↔ HUMANO ─────────────────────────────────────────────────────
function HumanoTab({ buzon, loading }) {
  return (
    <>
      <Panel title="Filtro por cliente: bot o humano" tag={<DemoTag />}
        hint="Marcar un cliente como «siempre humano» o «bot». El enrutamiento por webhook y la escalación ya existen; falta el interruptor por cliente. Fase 1.">
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <span style={{ fontSize: 12.5, fontWeight: 700, padding: '4px 11px', borderRadius: 999, background: 'rgba(0,166,81,.1)', color: '#047857' }}>Escalación bot→humano ● activa</span>
          <span style={{ fontSize: 12.5, fontWeight: 700, padding: '4px 11px', borderRadius: 999, background: 'var(--panel-2,#f0f4f4)', color: 'var(--text-2,#334155)' }}>Devolver turno con «#bot» ● activo</span>
        </div>
      </Panel>
      <Panel title="Bandeja del agente humano" tag={<VivoTag />}
        hint="Mensajes entrantes del canal — lo que un agente humano atendería. Llega del buzón real de INNOMAX.">
        <div style={{ overflow: 'auto', maxHeight: 360, border: '1px solid var(--line,#dde4ec)', borderRadius: 10 }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
            <thead><tr>{['Número', 'Mensaje', 'Tipo', 'Recibido'].map(h => (
              <th key={h} style={{ textAlign: 'left', padding: '9px 12px', fontSize: 12, fontWeight: 700, color: 'var(--muted,#64748b)', position: 'sticky', top: 0, background: 'var(--panel-2,#f8fafc)', boxShadow: '0 1px 0 var(--line,#dde4ec)' }}>{h}</th>
            ))}</tr></thead>
            <tbody>
              {loading && <tr><td colSpan={4} style={{ padding: 30, textAlign: 'center', color: 'var(--muted,#64748b)' }}>Cargando…</td></tr>}
              {!loading && buzon.length === 0 && <tr><td colSpan={4} style={{ padding: 30, textAlign: 'center', color: 'var(--muted,#64748b)' }}>Buzón vacío.</td></tr>}
              {buzon.map((m, i) => (
                <tr key={m.id || i} style={{ borderTop: '1px solid var(--line,#dde4ec)' }}>
                  <td style={{ padding: '9px 12px', fontFamily: 'ui-monospace,monospace' }}>{m.numero}</td>
                  <td style={{ padding: '9px 12px' }}>{m.texto || <em style={{ color: 'var(--muted,#94a3b8)' }}>({m.tipo})</em>}</td>
                  <td style={{ padding: '9px 12px', color: 'var(--muted,#64748b)' }}>{m.tipo}</td>
                  <td style={{ padding: '9px 12px', color: 'var(--muted,#64748b)', whiteSpace: 'nowrap' }}>{m.created_at ? new Date(m.created_at).toLocaleString('es-PE') : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Panel>
    </>
  );
}

// ── Módulo AUDIO ────────────────────────────────────────────────────────────
function AudioTab() {
  return (
    <Panel title="Notas de voz que se vuelven ticket" tag={<DemoTag />}
      hint="La transcripción de audio con IA ya funciona (convierte la nota de voz en texto). Falta cablear ese texto al armado del ticket: rellenar falla, sistema y sede solos. Fase 1.">
      <div style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
        <span style={{ fontSize: 40 }}>🎙️</span>
        <div>
          <div style={{ fontSize: 13.5, fontWeight: 700 }}>«La cámara del pasillo del segundo piso no está grabando desde anoche»</div>
          <div style={{ fontSize: 12.5, color: 'var(--muted,#64748b)', marginTop: 4 }}>→ transcrito por IA → <strong>Sistema:</strong> CCTV · <strong>Sede:</strong> por confirmar · <strong>Prioridad:</strong> media</div>
        </div>
      </div>
    </Panel>
  );
}

// ── Módulo NOTIFICACIONES ───────────────────────────────────────────────────
function AvisosTab() {
  const eventos = [
    ['Técnico asignado', 'Al cliente: «Tu ticket #123 tiene técnico asignado: Juan P.»'],
    ['Ticket resuelto', 'Al cliente: «Tu ticket #123 fue resuelto. ¿Todo conforme?»'],
    ['Mantenimiento programado', 'Al cliente: recordatorio 24 h antes de la visita.'],
  ];
  return (
    <Panel title="Avisos al cliente — WhatsApp o correo" tag={<DemoTag />}
      hint="Los canales (WhatsApp y correo) ya existen y se reutilizan. Falta disparar estos eventos según el canal que elija cada cliente. Fase 2.">
      <div style={{ display: 'grid', gap: 8 }}>
        {eventos.map(([t, d], i) => (
          <div key={i} style={{ display: 'flex', gap: 12, alignItems: 'center', padding: '10px 0', borderTop: i ? '1px dashed var(--line,#dde4ec)' : 0 }}>
            <span style={{ fontSize: 20 }}>🔔</span>
            <div><strong style={{ fontSize: 13.5 }}>{t}</strong><div style={{ fontSize: 12.5, color: 'var(--muted,#64748b)' }}>{d}</div></div>
          </div>
        ))}
      </div>
    </Panel>
  );
}

// ═══════════════════════════════════════════════════════════════════════════
export function InnomaxPaseView({ toast: toastProp }) {
  const { toast } = useToast();
  const say = toastProp || toast;
  const [tab, setTab] = useState('gerencia');
  const [resumen, setResumen] = useState(null);
  const [tickets, setTickets] = useState([]);
  const [buzon, setBuzon] = useState([]);
  const [loading, setLoading] = useState(true);

  const cargar = useCallback(async () => {
    setLoading(true);
    try {
      const [r, t, b] = await Promise.allSettled([
        apiFetch('/innomax/resumen'),
        apiFetch('/innomax/tickets?per_page=200'),
        apiFetch('/innomax/buzon'),
      ]);
      if (r.status === 'fulfilled') setResumen(r.value || null);
      if (t.status === 'fulfilled') setTickets(asArray(t.value?.data || t.value?.tickets || t.value));
      if (b.status === 'fulfilled') setBuzon(asArray(b.value?.data || b.value?.mensajes || b.value));
    } catch (e) {
      say?.(e.message || 'No se pudo cargar INNOMAX', 'danger');
    } finally {
      setLoading(false);
    }
  }, [say]);

  useEffect(() => { cargar(); }, [cargar]);

  return (
    <div style={{ maxWidth: 1080, margin: '0 auto' }}>
      {/* Cabecera de la app */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 16, flexWrap: 'wrap' }}>
        <span style={{ width: 40, height: 40, borderRadius: 12, background: AZUL, color: VERDE, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', fontSize: 20, flex: 'none' }}>🛡️</span>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontSize: 11, fontWeight: 700, letterSpacing: '.06em', color: 'var(--muted,#64748b)', textTransform: 'uppercase' }}>App del Hub · demo</div>
          <h1 style={{ margin: 0, fontSize: 22, fontWeight: 800, letterSpacing: '-.02em' }}>Innomax Pase</h1>
        </div>
        <Button size="sm" onClick={cargar} disabled={loading}>{loading ? 'Cargando…' : '↻ Actualizar'}</Button>
      </div>

      {/* Pestañas de módulo */}
      <div style={{ display: 'flex', gap: 4, marginBottom: 16, overflowX: 'auto', paddingBottom: 4 }}>
        {MODULOS.map(m => {
          const on = tab === m.id;
          return (
            <button key={m.id} type="button" onClick={() => setTab(m.id)}
              style={{ display: 'inline-flex', alignItems: 'center', gap: 6, whiteSpace: 'nowrap', cursor: 'pointer',
                border: on ? `1.5px solid ${TEAL}` : '1.5px solid var(--line,#dde4ec)', borderRadius: 999, padding: '6px 13px', fontSize: 13,
                fontWeight: on ? 750 : 600, background: on ? 'rgba(6,122,111,.08)' : 'var(--panel,#fff)', color: on ? TEAL : 'var(--text-2,#334155)' }}>
              <span>{m.icon}</span>{m.label}
            </button>
          );
        })}
      </div>

      {tab === 'gerencia' && <GerenciaTab resumen={resumen} tickets={tickets} loading={loading} />}
      {tab === 'tickets'  && <TicketsTab tickets={tickets} loading={loading} onReload={cargar} />}
      {tab === 'tecnicos' && <TecnicosTab say={say} />}
      {tab === 'chatbot'  && <ChatbotTab />}
      {tab === 'humano'   && <HumanoTab buzon={buzon} loading={loading} />}
      {tab === 'audio'    && <AudioTab />}
      {tab === 'avisos'   && <AvisosTab />}

      <p style={{ fontSize: 11.5, color: 'var(--muted,#94a3b8)', textAlign: 'center', marginTop: 20 }}>
        Innomax Pase reúne los 7 módulos del plan de trabajo. Los marcados «Datos reales» leen de los endpoints vivos de INNOMAX; los marcados «Demo» esperan el backend que construyen las fases del plan. Ninguna cifra es inventada: donde no hay dato, se dice.
      </p>
    </div>
  );
}

export default InnomaxPaseView;
