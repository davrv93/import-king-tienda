// ═══════════════════════════════════════════════════════════════════════════
// AGENDA DE SERVICIOS — citas de inyectables, presión, glucosa… con
// recordatorio automático por WhatsApp (víspera + 2 h antes), confirmación
// respondiendo 1/2, y recurrencia para crónicos: cada «Atendida» siembra la
// cita del próximo ciclo. Tres vistas: Día (trabajo), Semana y Mes (panorama).
// ═══════════════════════════════════════════════════════════════════════════

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { apiFetch, asArray, Button, Field, Modal, useDialog, useToast } from '../core/shared.jsx';
import { usePermission } from '../core/permissions.js';
import { useRouteTab, useRouteQuery } from '../core/routeState.js';
import AgendaReporte from '../components/agenda/AgendaReporte.jsx';

const NAVY = '#0d2340';
const COLORES = ['#6d34b8', '#2b7fd4', '#e0a109', '#00a651', '#0d9488', '#b45309'];

const ESTADOS = {
  pendiente:  { label: 'Pendiente',    color: '#64748b' },
  recordada:  { label: 'Recordada',    color: '#2b7fd4' },
  confirmada: { label: 'Confirmada',   color: '#00a651' },
  atendida:   { label: 'Atendida',     color: '#64748b' },
  no_vino:    { label: 'No vino',      color: '#dc2626' },
  cancelada:  { label: 'Cancelada',    color: '#94a3b8' },
};

const iso = (d) => d.toISOString().slice(0, 10);
const hoyISO = () => iso(new Date());
const DIAS = ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb'];
const MESES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'set', 'oct', 'nov', 'dic'];
const fmtDia = (f) => { const d = new Date(f + 'T12:00:00'); return `${DIAS[d.getDay()]} ${d.getDate()} ${MESES[d.getMonth()]}`; };

function lunesDe(f) {
  const d = new Date(f + 'T12:00:00');
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  return iso(d);
}
function sumaDias(f, n) { const d = new Date(f + 'T12:00:00'); d.setDate(d.getDate() + n); return iso(d); }

function ChipEstado({ estado }) {
  const e = ESTADOS[estado] || { label: estado, color: '#64748b' };
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 11.5, fontWeight: 700, color: e.color, whiteSpace: 'nowrap' }}>
      <span style={{ width: 7, height: 7, borderRadius: 999, background: e.color }} />{e.label}
    </span>
  );
}

/**
 * Props:
 *   embedded      → incrustada en «Mi día» del doctor (sin título propio, sin panel).
 *   doctorUserId  → solo las citas de ese doctor; las nuevas nacen con él fijo.
 *   initialVista  → dia | semana | mes (default: mes; embebida: semana).
 *   onChange      → avisa al contenedor tras crear/editar/cerrar una cita.
 *   routeParams / navigate → la vista y la fecha viven en la URL
 *                  ('agenda_servicios/semana?fecha=2026-09-08'); embebida no se pasan.
 */
export default function AgendaServiciosView({ toast: toastProp, currentUser, embedded = false, doctorUserId = null, initialVista, onChange, routeParams, navigate, routeView = 'agenda_servicios' }) {
  const ft = useToast();
  const aviso = toastProp || ft?.toast || (() => {});
  const { dialog, dialogEl } = useDialog();
  const perm = usePermission(currentUser);
  const canReporte = !embedded && (perm.isAdmin || perm.can('reports:read') || perm.can('sales:export') || perm.canAccess('reports'));

  // Standalone: la vista va como segmento ('agenda_servicios/semana') y la
  // fecha como query. Incrustada (Mi día): el segmento lo usa la consulta
  // abierta, así que vista y fecha van ambas como query ('hc_dia?vista=mes').
  const vistaDefecto = initialVista || (embedded ? 'semana' : 'mes');
  const [vistaSeg, setVistaSeg] = useRouteTab({ routeParams, navigate: embedded ? undefined : navigate, view: routeView, tabs: ['dia', 'semana', 'mes', 'reporte'], defaultTab: vistaDefecto });
  const [q, setQ] = useRouteQuery({ routeParams, navigate, view: routeView, defaults: { fecha: '', vista: '' } });
  const vista = embedded ? (['dia', 'semana', 'mes'].includes(q.vista) ? q.vista : vistaDefecto) : vistaSeg;
  const setVista = (v) => { if (embedded) setQ((x) => ({ ...x, vista: v === vistaDefecto ? '' : v })); else setVistaSeg(v); };
  const fecha = /^\d{4}-\d{2}-\d{2}$/.test(String(q.fecha || '')) ? q.fecha : hoyISO();
  const setFecha = (f) => setQ((x) => ({ ...x, fecha: f === hoyISO() ? '' : f }));
  const [citas, setCitas] = useState([]);
  const [colgados, setColgados] = useState([]);
  const [servicios, setServicios] = useState([]);
  const [loading, setLoading] = useState(true);
  const [sinTabla, setSinTabla] = useState(false);
  const [form, setForm] = useState(null);          // modal nueva/editar
  // App historia-clinica: si está instalada, la cita puede llevar doctor.
  const [doctores, setDoctores] = useState([]);
  const canCitas = perm.can('agenda:citas');
  const canEliminarCita = perm.can('agenda:eliminar');
  // Horas ya tomadas por el doctor elegido en el formulario (aviso previo).
  const [ocupadas, setOcupadas] = useState([]);
  useEffect(() => {
    (async () => {
      try { const r = await apiFetch('/hc/doctores'); setDoctores(r?.items || []); }
      catch { setDoctores([]); } // app no instalada: el selector no se monta
    })();
  }, []);
  const [repro, setRepro] = useState(null);        // modal reprogramar
  const [det, setDet] = useState(null);            // modal detalle de una cita
  const [guardando, setGuardando] = useState(false);
  const [errorForm, setErrorForm] = useState('');
  const [clientes, setClientes] = useState([]);    // sugerencias del buscador

  const rango = useMemo(() => {
    if (vista === 'dia' || vista === 'reporte') return [fecha, fecha];
    if (vista === 'semana') { const l = lunesDe(fecha); return [l, sumaDias(l, 6)]; }
    const d = new Date(fecha + 'T12:00:00');
    const ini = iso(new Date(d.getFullYear(), d.getMonth(), 1, 12));
    const fin = iso(new Date(d.getFullYear(), d.getMonth() + 1, 0, 12));
    return [ini, fin];
  }, [vista, fecha]);

  const cargar = useCallback(async () => {
    setLoading(true);
    try {
      const filtroDoctor = doctorUserId ? `&doctor_user_id=${doctorUserId}` : '';
      const r = await apiFetch(`/botica/agenda?desde=${rango[0]}&hasta=${rango[1]}${filtroDoctor}`);
      setCitas(asArray(r?.items)); setColgados(asArray(r?.colgados));
      setSinTabla(!!r?.sin_tabla);
    } catch (e) { aviso(e.message || 'No se pudo cargar la agenda.', 'danger'); }
    finally { setLoading(false); }
  }, [rango, aviso, doctorUserId]);

  useEffect(() => { if (vista !== 'reporte') cargar(); }, [cargar, vista]);
  // Cambió algo: recargar y avisar al contenedor (Mi día refresca sus citas).
  const refrescar = useCallback(() => { cargar(); onChange?.(); }, [cargar, onChange]);

  // Horas ocupadas del doctor el día elegido en el formulario (misma regla que
  // aplica el servidor: un doctor, una cita por hora).
  useEffect(() => {
    const did = form?.doctor_user_id; const f = form?.fecha;
    if (!did || !/^\d{4}-\d{2}-\d{2}$/.test(String(f || ''))) { setOcupadas([]); return; }
    let vivo = true;
    apiFetch(`/botica/agenda/ocupadas?doctor_user_id=${did}&fecha=${f}${form?.id ? `&excluir=${form.id}` : ''}`)
      .then((r) => { if (vivo) setOcupadas(asArray(r?.items)); })
      .catch(() => { if (vivo) setOcupadas([]); });
    return () => { vivo = false; };
  }, [form?.doctor_user_id, form?.fecha, form?.id]);
  const horaOcupada = form ? ocupadas.find((o) => o.hora === form.hora) : null;
  useEffect(() => { apiFetch('/botica/agenda/servicios').then((r) => setServicios(asArray(r?.items))).catch(() => {}); }, []);

  const colorServicio = useCallback((nombre) => {
    const idx = Math.max(0, servicios.findIndex((s) => s.nombre === nombre));
    return COLORES[idx % COLORES.length];
  }, [servicios]);

  const mover = (n) => {
    const paso = vista === 'dia' ? n : vista === 'semana' ? n * 7 : 0;
    if (vista === 'mes') {
      const d = new Date(fecha + 'T12:00:00'); d.setMonth(d.getMonth() + n); setFecha(iso(d));
    } else setFecha(sumaDias(fecha, paso));
  };

  // ── acciones ──
  const marcar = async (c, estado) => {
    if (estado === 'atendida') {
      const ok = await dialog.confirm({
        title: '¿Marcar la cita como atendida?',
        text: c.recurrente_dias
          ? `Se agendará sola la siguiente (${c.recurrente_dias} días después) y el cliente recibirá la nueva fecha por WhatsApp.`
          : 'El servicio se cobra en caja como siempre.',
      });
      if (!ok) return;
    }
    try {
      const r = await apiFetch(`/botica/agenda/${c.id}/estado`, { method: 'POST', body: { estado } });
      aviso(r?.siguiente
        ? `Atendida. La próxima quedó agendada para el ${fmtDia(r.siguiente.fecha)} a las ${r.siguiente.hora}.`
        : 'Cita actualizada.', 'success');
      refrescar();
    } catch (e) { aviso(e.message || 'No se pudo actualizar.', 'danger'); }
  };

  const recordar = async (c) => {
    try {
      await apiFetch(`/botica/agenda/${c.id}/recordar`, { method: 'POST', body: {} });
      aviso('Recordatorio enviado al cliente.', 'success'); cargar();
    } catch (e) { aviso(e.message || 'No se pudo enviar.', 'danger'); }
  };

  const abrirEditar = (c) => {
    setDet(null);
    setForm({ id: c.id, cliente_nombre: c.cliente_nombre, numero: c.numero || '', customer_id: c.customer_id,
      service_id: c.service_id, fecha: c.fecha, hora: c.hora, recurrente: !!c.recurrente_dias, nota: c.nota || '',
      doctor_user_id: c.doctor_user_id || null });
    setErrorForm(''); setClientes([]);
  };

  const eliminar = async (c) => {
    if (!canEliminarCita) { aviso('Tu rol no puede eliminar citas (acción agenda:eliminar).', 'warning'); return; }
    const ok = await dialog.confirm({
      title: `¿Eliminar la cita de ${c.cliente_nombre}?`,
      text: 'Se borra del calendario y no se puede deshacer. Si el cliente ya fue avisado, considera reprogramarla en su lugar.',
      danger: true,
    });
    if (!ok) return;
    try {
      await apiFetch(`/botica/agenda/${c.id}/eliminar`, { method: 'POST', body: {} });
      aviso('Cita eliminada.', 'success');
      setDet(null); refrescar();
    } catch (e) { aviso(e.message || 'No se pudo eliminar.', 'danger'); }
  };

  const abrirNueva = (f = fecha) => {
    if (!canCitas) { aviso('Tu rol no puede crear o editar citas (acción agenda:citas).', 'warning'); return; }
    // Doctor por defecto: el fijo (Mi día del doctor) o, si la empresa tiene un
    // solo doctor, ese. Sin doctor la cita es de mostrador y NO aparece en
    // «Mi día» (era la confusión: «ya la programé y no sale»).
    const doctorDefecto = doctorUserId || (embedded && doctores.length === 1 ? doctores[0].user_id : null);
    setForm({ cliente_nombre: '', numero: '', customer_id: null, service_id: servicios[0]?.id || null, fecha: f, hora: '10:00', recurrente: false, nota: '', doctor_user_id: doctorDefecto });
    setErrorForm(''); setClientes([]);
  };

  const buscarCliente = async (q) => {
    setForm((x) => ({ ...x, cliente_nombre: q, customer_id: null }));
    if (q.trim().length < 2) { setClientes([]); return; }
    try {
      const r = await apiFetch(`/customers?search=${encodeURIComponent(q)}&per_page=6`);
      // El endpoint devuelve customer_name/phone (no name): se normaliza aquí
      // para que las sugerencias nunca salgan en blanco.
      setClientes(asArray(r?.data || r?.items || r).map((cl) => ({
        id: cl.id,
        nombre: cl.customer_name || cl.name || cl.nombre || '',
        telefono: cl.phone || cl.customer_phone || cl.telefono || '',
        doc: cl.customer_document || '',
      })).filter((cl) => cl.nombre).slice(0, 6));
    } catch (e) { /* el buscador es un atajo: sin él, se escribe a mano */ }
  };

  const guardar = async () => {
    if (!form.cliente_nombre.trim()) { setErrorForm('Escribe el nombre del cliente.'); return; }
    if (horaOcupada) { setErrorForm(`El doctor ya tiene una cita a las ${form.hora} (${horaOcupada.cliente_nombre}). Elige otra hora.`); return; }
    setGuardando(true); setErrorForm('');
    try {
      await apiFetch('/botica/agenda', { method: 'POST', body: {
        id: form.id, cliente_nombre: form.cliente_nombre, numero: form.numero, customer_id: form.customer_id,
        service_id: form.service_id, fecha: form.fecha, hora: form.hora,
        recurrente_dias: form.recurrente ? 30 : 0, nota: form.nota,
        doctor_user_id: form.doctor_user_id || null,
      } });
      aviso(form.id ? 'Cita actualizada.' : (form.numero ? 'Cita agendada; el cliente recibió la confirmación.' : 'Cita agendada.'), 'success');
      setForm(null); refrescar();
    } catch (e) { setErrorForm(e.message || 'No se pudo guardar.'); }
    finally { setGuardando(false); }
  };

  const reprogramar = async () => {
    setGuardando(true);
    try {
      await apiFetch(`/botica/agenda/${repro.id}/reprogramar`, { method: 'POST', body: { fecha: repro.fecha, hora: repro.hora } });
      aviso('Cita reprogramada; el cliente fue avisado.', 'success');
      setRepro(null); refrescar();
    } catch (e) { aviso(e.message || 'No se pudo reprogramar.', 'danger'); }
    finally { setGuardando(false); }
  };

  // ── derivados ──
  const kpis = useMemo(() => {
    const hoy = citas.filter((c) => c.fecha === fecha);
    const base = vista === 'dia' ? hoy : citas;
    return {
      total: base.length,
      confirmadas: base.filter((c) => c.estado === 'confirmada').length,
      sinResponder: base.filter((c) => c.estado === 'recordada').length,
      atendidas: base.filter((c) => c.estado === 'atendida').length,
    };
  }, [citas, fecha, vista]);

  const titulo = vista === 'dia' ? fmtDia(fecha)
    : vista === 'semana' ? `${fmtDia(rango[0])} – ${fmtDia(rango[1])}`
    : `${['Enero','Febrero','Marzo','Abril','Mayo','Junio','Julio','Agosto','Setiembre','Octubre','Noviembre','Diciembre'][new Date(fecha + 'T12:00:00').getMonth()]} ${new Date(fecha + 'T12:00:00').getFullYear()}`;

  const doctorFijo = doctorUserId ? doctores.find((d) => Number(d.user_id) === Number(doctorUserId)) : null;

  return (
    <section className={embedded ? 'agenda-embed' : 'panel span-12'}>
      {dialogEl}

      {/* ── Cabecera ── */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap', marginBottom: 12 }}>
        {!embedded && (
        <div style={{ minWidth: 0 }}>
          <h2 style={{ borderLeft: `4px solid ${NAVY}`, paddingLeft: 9, margin: 0, fontSize: 18 }}>Agenda de servicios</h2>
          <p className="muted" style={{ margin: '3px 0 0 13px', fontSize: 12.5 }}>El recordatorio por WhatsApp sale solo; el cliente confirma respondiendo 1.</p>
        </div>
        )}
        <div style={{ display: 'inline-flex', border: '1.5px solid var(--line,#dde4ec)', borderRadius: 999, background: 'var(--panel,#fff)', padding: 3 }}>
          {[['dia', 'Día'], ['semana', 'Semana'], ['mes', 'Mes'], ...(canReporte ? [['reporte', 'Reporte']] : [])].map(([k, l]) => (
            <button key={k} type="button" onClick={() => setVista(k)}
              style={{ cursor: 'pointer', border: 0, borderRadius: 999, padding: '4px 15px', fontSize: 12, fontWeight: 700,
                background: vista === k ? NAVY : 'transparent', color: vista === k ? '#fff' : 'var(--muted,#64748b)' }}>{l}</button>
          ))}
        </div>
        <span style={{ flex: 1 }} />
        {vista !== 'reporte' && (
        <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
          <Button size="sm" onClick={() => mover(-1)}>‹</Button>
          <button type="button" onClick={() => setFecha(hoyISO())}
            style={{ cursor: 'pointer', border: `1.5px solid ${NAVY}`, borderRadius: 999, padding: '4px 14px', fontSize: 12.5, fontWeight: 700, color: '#fff', background: NAVY, whiteSpace: 'nowrap' }}>
            {titulo}
          </button>
          <Button size="sm" onClick={() => mover(1)}>›</Button>
          <Button size="sm" variant="primary" onClick={() => abrirNueva()} data-accion="agenda:citas">＋ Nueva cita</Button>
        </div>
        )}
      </div>

      {/* ═══ REPORTE (administración) ═══ */}
      {vista === 'reporte' && canReporte && (
        <AgendaReporte doctores={doctores} toast={aviso} routeParams={routeParams} navigate={navigate} />
      )}

      {sinTabla && (
        <div style={{ border: '1.5px solid #dc2626', background: 'rgba(220,38,38,.06)', borderRadius: 10, padding: '10px 14px', marginBottom: 12, fontSize: 12.5 }}>
          El módulo aún no está instalado en esta instancia (falta la migración de la agenda).
        </div>
      )}

      {/* ── KPIs + leyenda ── */}
      {vista !== 'reporte' && (
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', marginBottom: 12 }}>
        {[['Citas', kpis.total, null], ['Confirmadas', kpis.confirmadas, '#00a651'], ['Sin responder', kpis.sinResponder, '#c2780a'], ['Atendidas', kpis.atendidas, null]].map(([l, v, c]) => (
          <div key={l} style={{ background: 'var(--panel,#fff)', border: `1px solid ${c ? c + '55' : 'var(--line,#dde4ec)'}`, borderRadius: 10, padding: '6px 13px' }}>
            <span style={{ fontSize: 10, fontWeight: 700, letterSpacing: '.05em', textTransform: 'uppercase', color: 'var(--muted,#64748b)' }}>{l}</span>
            <span style={{ display: 'block', fontSize: 16, fontWeight: 800, fontVariantNumeric: 'tabular-nums', color: c || 'inherit' }}>{v}</span>
          </div>
        ))}
        <span style={{ flex: 1 }} />
        {servicios.slice(0, 6).map((s, i) => (
          <span key={s.id} style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 11.5, fontWeight: 600, color: 'var(--muted,#64748b)' }}>
            <span style={{ width: 9, height: 9, borderRadius: 999, background: COLORES[i % COLORES.length] }} />{s.nombre}
          </span>
        ))}
      </div>
      )}

      {vista === 'reporte' ? null : loading ? <p className="muted" style={{ padding: 16 }}>Cargando la agenda…</p> : (
        <>
          {/* ═══ VISTA DÍA ═══ */}
          {vista === 'dia' && (
            <>
              {citas.length === 0 ? (
                <div style={{ border: '1px dashed var(--line,#dde4ec)', borderRadius: 12, padding: '26px 20px', textAlign: 'center' }}>
                  <strong style={{ fontSize: 13.5 }}>Sin citas para {fmtDia(fecha)}</strong>
                  <p className="muted" style={{ margin: '6px 0 10px', fontSize: 12.5 }}>Agenda un inyectable o un control y el cliente recibe la confirmación al instante.</p>
                  <Button size="sm" variant="primary" onClick={() => abrirNueva()} data-accion="agenda:citas">＋ Nueva cita</Button>
                </div>
              ) : (
                <div style={{ overflowX: 'auto' }}>
                  <table className="std-table" style={{ minWidth: 760 }}>
                    <thead><tr><th style={{ width: 70 }}>Hora</th><th>Cliente</th><th>Servicio</th><th>Estado</th><th style={{ width: 250 }}></th></tr></thead>
                    <tbody>
                      {citas.map((c) => {
                        const cerrada = ['atendida', 'cancelada'].includes(c.estado);
                        return (
                          <tr key={c.id} style={{ opacity: cerrada ? 0.6 : 1, background: c.estado === 'confirmada' ? 'rgba(0,166,81,.04)' : c.estado === 'no_vino' ? 'rgba(220,38,38,.04)' : undefined }}>
                            <td style={{ fontWeight: 800, fontVariantNumeric: 'tabular-nums' }}>{c.hora}</td>
                            <td>
                              <button type="button" data-accion-abrir="agenda:eliminar" onClick={() => setDet(c)}
                                style={{ border: 0, background: 'none', padding: 0, font: 'inherit', fontSize: 12.5, fontWeight: 700, cursor: 'pointer', color: 'inherit', textDecoration: 'underline dotted', textUnderlineOffset: 3 }}>
                                {c.cliente_nombre}
                              </button>
                              <div className="muted" style={{ fontSize: 11 }}>
                                {c.numero ? `+${c.numero}` : 'sin WhatsApp'}{c.recurrente_dias ? ` · crónico, cada ${c.recurrente_dias} días` : ''}
                              </div>
                            </td>
                            <td>
                              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, fontWeight: 600 }}>
                                <span style={{ width: 8, height: 8, borderRadius: 2, background: colorServicio(c.servicio_nombre) }} />
                                {c.servicio_nombre}{c.precio != null ? <span className="muted"> · S/ {Number(c.precio).toFixed(2)}</span> : null}
                              </span>
                            </td>
                            <td><ChipEstado estado={c.estado} /></td>
                            <td>
                              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                                {!cerrada && c.estado !== 'no_vino' && (
                                  <Button size="sm" variant="primary" onClick={() => marcar(c, 'atendida')}>Atendida</Button>
                                )}
                                {c.estado === 'recordada' && c.numero && (
                                  <Button size="sm" onClick={() => recordar(c)}>Reenviar recordatorio</Button>
                                )}
                                {c.estado === 'no_vino' && (
                                  <Button size="sm" variant="primary" onClick={() => setRepro({ id: c.id, fecha: hoyISO(), hora: c.hora, nombre: c.cliente_nombre })}>Reagendar</Button>
                                )}
                                {!cerrada && (
                                  <button type="button" onClick={() => setRepro({ id: c.id, fecha: c.fecha, hora: c.hora, nombre: c.cliente_nombre })}
                                    style={{ border: 0, background: 'none', padding: 0, fontSize: 11.5, fontWeight: 700, color: 'var(--primary,#067a6f)', cursor: 'pointer' }}>Reprogramar</button>
                                )}
                                {!cerrada && c.estado !== 'no_vino' && (
                                  <button type="button" onClick={() => marcar(c, 'no_vino')}
                                    style={{ border: 0, background: 'none', padding: 0, fontSize: 11.5, fontWeight: 700, color: '#dc2626', cursor: 'pointer' }}>No vino</button>
                                )}
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
              {colgados.length > 0 && (
                <div style={{ marginTop: 12, border: '1px solid rgba(220,38,38,.35)', borderRadius: 10, padding: '10px 13px' }}>
                  <strong style={{ fontSize: 12.5, color: '#dc2626' }}>Por reagendar ({colgados.length})</strong>
                  {colgados.map((c) => (
                    <div key={c.id} style={{ display: 'flex', gap: 10, alignItems: 'center', fontSize: 12, padding: '5px 0' }}>
                      <span className="muted" style={{ fontVariantNumeric: 'tabular-nums' }}>{fmtDia(c.fecha)}</span>
                      <strong style={{ flex: 1 }}>{c.cliente_nombre}</strong>
                      <span className="muted">{c.servicio_nombre}</span>
                      <Button size="sm" onClick={() => setRepro({ id: c.id, fecha: hoyISO(), hora: c.hora, nombre: c.cliente_nombre })}>Reagendar</Button>
                    </div>
                  ))}
                </div>
              )}
            </>
          )}

          {/* ═══ VISTA SEMANA ═══ */}
          {vista === 'semana' && (
            <div style={{ overflowX: 'auto' }}>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(7, minmax(150px, 1fr))', gap: 8, minWidth: 1080 }}>
                {Array.from({ length: 7 }, (_, i) => sumaDias(rango[0], i)).map((f) => {
                  const delDia = citas.filter((c) => c.fecha === f);
                  const esHoy = f === hoyISO();
                  return (
                    <div key={f} style={{ background: 'var(--panel,#fff)', border: esHoy ? '2px solid #00a651' : '1px solid var(--line,#dde4ec)', borderRadius: 12, padding: 10, minHeight: 160 }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: 8 }}>
                        <strong style={{ fontSize: 12, color: esHoy ? '#00a651' : 'inherit' }}>{fmtDia(f)}</strong>
                        <button type="button" onClick={() => abrirNueva(f)} title="Nueva cita este día"
                          style={{ border: 0, background: 'none', padding: 0, fontSize: 14, fontWeight: 800, color: 'var(--primary,#067a6f)', cursor: 'pointer' }}>＋</button>
                      </div>
                      <div style={{ display: 'grid', gap: 5 }}>
                        {delDia.map((c) => (
                          <button key={c.id} type="button" onClick={() => setDet(c)} title="Ver la cita"
                            style={{ cursor: 'pointer', textAlign: 'left', font: 'inherit', border: 0, borderLeft: `3px solid ${colorServicio(c.servicio_nombre)}`,
                              background: c.estado === 'no_vino' ? 'rgba(220,38,38,.07)' : c.estado === 'recordada' ? 'rgba(224,161,9,.09)' : 'rgba(13,35,64,.05)',
                              borderRadius: 8, padding: '5px 8px', fontSize: 10.5, lineHeight: 1.35,
                              opacity: ['atendida', 'cancelada'].includes(c.estado) ? 0.55 : 1,
                              boxShadow: c.estado === 'confirmada' ? '0 0 0 2px rgba(0,166,81,.4)' : 'none' }}>
                            <b style={{ display: 'block', fontSize: 11 }}>{c.hora} · {c.cliente_nombre}</b>
                            {c.servicio_nombre}
                          </button>
                        ))}
                        {delDia.length === 0 && <span className="muted" style={{ fontSize: 10.5 }}>—</span>}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* ═══ VISTA MES ═══ */}
          {vista === 'mes' && (() => {
            const primero = rango[0];
            const inicio = lunesDe(primero);
            const semanas = [];
            for (let w = 0; w < 6; w++) {
              const fila = Array.from({ length: 7 }, (_, i) => sumaDias(inicio, w * 7 + i));
              if (fila[0] > rango[1]) break;
              semanas.push(fila);
            }
            const mesDe = (f) => f >= rango[0] && f <= rango[1];
            return (
              <div style={{ background: 'var(--panel,#fff)', border: '1px solid var(--line,#dde4ec)', borderRadius: 14, overflow: 'hidden' }}>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(7, minmax(0,1fr))', borderBottom: '1px solid var(--line,#dde4ec)', background: 'var(--panel-2,#f8fafc)' }}>
                  {['lun', 'mar', 'mié', 'jue', 'vie', 'sáb', 'dom'].map((d) => (
                    <span key={d} style={{ padding: '7px 10px', fontSize: 11, fontWeight: 700, letterSpacing: '.05em', textTransform: 'uppercase', color: 'var(--muted,#64748b)' }}>{d}</span>
                  ))}
                </div>
                {semanas.map((fila, wi) => (
                  <div key={wi} style={{ display: 'grid', gridTemplateColumns: 'repeat(7, minmax(0,1fr))', borderBottom: wi < semanas.length - 1 ? '1px solid var(--line,#eef2f7)' : 'none' }}>
                    {fila.map((f) => {
                      const delDia = citas.filter((c) => c.fecha === f && mesDe(f));
                      const noVino = delDia.filter((c) => c.estado === 'no_vino').length;
                      const esHoy = f === hoyISO();
                      const cargado = delDia.length >= 8;
                      return (
                        <div key={f} role="button" tabIndex={mesDe(f) ? 0 : -1}
                          onClick={() => { if (mesDe(f)) abrirNueva(f); }}
                          title={mesDe(f) ? 'Clic para agendar una cita este día' : undefined}
                          style={{ cursor: mesDe(f) ? 'pointer' : 'default', borderRight: '1px solid var(--line,#eef2f7)',
                            background: cargado ? 'rgba(224,161,9,.06)' : 'transparent', minHeight: 96, padding: '7px 9px',
                            boxShadow: esHoy ? 'inset 0 0 0 2px #00a651' : 'none' }}>
                          <button type="button" title="Abrir la agenda de este día"
                            onClick={(e) => { e.stopPropagation(); if (mesDe(f)) { setVista('dia'); setFecha(f); } }}
                            style={{ border: 0, background: 'none', padding: 0, font: 'inherit', fontSize: 12, fontWeight: 800, fontVariantNumeric: 'tabular-nums',
                              cursor: mesDe(f) ? 'pointer' : 'default', color: mesDe(f) ? (esHoy ? '#00a651' : 'inherit') : 'var(--line-strong,#cbd5e1)' }}>
                            {Number(f.slice(8, 10))}
                          </button>
                          <div style={{ display: 'grid', gap: 3, marginTop: 4 }}>
                            {delDia.slice(0, 3).map((c) => (
                              <button key={c.id} type="button" title={`${c.servicio_nombre} · ${(ESTADOS[c.estado] || {}).label || c.estado}`}
                                onClick={(e) => { e.stopPropagation(); setDet(c); }}
                                style={{ cursor: 'pointer', textAlign: 'left', font: 'inherit', border: 0,
                                  borderLeft: `3px solid ${colorServicio(c.servicio_nombre)}`,
                                  background: c.estado === 'no_vino' ? 'rgba(220,38,38,.08)' : 'rgba(13,35,64,.05)',
                                  borderRadius: 6, padding: '2px 7px', fontSize: 10.5, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
                                  opacity: ['atendida', 'cancelada'].includes(c.estado) ? 0.55 : 1,
                                  boxShadow: c.estado === 'confirmada' ? '0 0 0 1.5px rgba(0,166,81,.45)' : 'none' }}>
                                <b style={{ fontVariantNumeric: 'tabular-nums' }}>{c.hora}</b> {c.cliente_nombre}
                              </button>
                            ))}
                            {delDia.length > 3 && (
                              <button type="button" onClick={(e) => { e.stopPropagation(); setVista('dia'); setFecha(f); }}
                                style={{ border: 0, background: 'none', padding: 0, font: 'inherit', fontSize: 10.5, fontWeight: 800, color: 'var(--primary,#067a6f)', cursor: 'pointer', textAlign: 'left' }}>
                                +{delDia.length - 3} más
                              </button>
                            )}
                            {noVino > 0 && <span style={{ fontSize: 10, fontWeight: 800, color: '#dc2626' }}>● {noVino} no vino</span>}
                            {cargado && <span style={{ fontSize: 10, fontWeight: 800, color: '#c2780a' }}>día cargado · {delDia.length} citas</span>}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                ))}
              </div>
            );
          })()}
        </>
      )}

      {/* ── Modal detalle de la cita ── */}
      <Modal open={!!det} title={det ? `Cita — ${det.cliente_nombre}` : ''} onClose={() => setDet(null)}
        footer={det ? (
          <>
            <button type="button" data-accion="agenda:eliminar" onClick={() => eliminar(det)}
              style={{ border: 0, background: 'none', padding: '7px 10px', font: 'inherit', fontSize: 12.5, fontWeight: 700, color: '#dc2626', cursor: 'pointer', marginRight: 'auto' }}>
              Eliminar
            </button>
            <Button onClick={() => abrirEditar(det)}>Editar</Button>
            {!['atendida', 'cancelada', 'no_vino'].includes(det.estado) && (
              <Button variant="primary" onClick={() => { const c = det; setDet(null); marcar(c, 'atendida'); }}>Atendida</Button>
            )}
          </>
        ) : null}>
        {det && (
          <div style={{ display: 'grid', gap: 10 }}>
            <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
              <ChipEstado estado={det.estado} />
              <span style={{ fontSize: 13, fontWeight: 800, fontVariantNumeric: 'tabular-nums' }}>{fmtDia(det.fecha)} · {det.hora}</span>
            </div>
            <div style={{ display: 'grid', gap: 6, fontSize: 12.5, border: '1px solid var(--line,#dde4ec)', borderRadius: 10, padding: '10px 13px' }}>
              <div style={{ display: 'flex', gap: 8 }}><span className="muted" style={{ minWidth: 84 }}>Servicio</span>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontWeight: 600 }}>
                  <span style={{ width: 8, height: 8, borderRadius: 2, background: colorServicio(det.servicio_nombre) }} />
                  {det.servicio_nombre}{det.precio != null ? ` · S/ ${Number(det.precio).toFixed(2)}` : ''}
                </span>
              </div>
              <div style={{ display: 'flex', gap: 8 }}><span className="muted" style={{ minWidth: 84 }}>WhatsApp</span>
                <span style={{ fontVariantNumeric: 'tabular-nums' }}>{det.numero ? `+${det.numero}` : 'sin número (no recibe recordatorios)'}</span>
              </div>
              <div style={{ display: 'flex', gap: 8 }}><span className="muted" style={{ minWidth: 84 }}>Recurrencia</span>
                <span>{det.recurrente_dias ? `crónico: se reagenda cada ${det.recurrente_dias} días al atenderla` : 'cita única'}</span>
              </div>
              <div style={{ display: 'flex', gap: 8 }}><span className="muted" style={{ minWidth: 84 }}>Recordatorio</span>
                <span>{det.recordada_at ? `enviado el ${String(det.recordada_at).slice(0, 16).replace('T', ' ')}` : 'aún no enviado (sale la víspera a las 5 p. m.)'}</span>
              </div>
              {det.nota && (
                <div style={{ display: 'flex', gap: 8 }}><span className="muted" style={{ minWidth: 84 }}>Nota</span><span>{det.nota}</span></div>
              )}
            </div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              {det.numero && !['atendida', 'cancelada'].includes(det.estado) && (
                <Button size="sm" onClick={() => { const c = det; setDet(null); recordar(c); }}>Reenviar recordatorio</Button>
              )}
              {!['atendida', 'cancelada'].includes(det.estado) && (
                <Button size="sm" onClick={() => { setRepro({ id: det.id, fecha: det.fecha, hora: det.hora, nombre: det.cliente_nombre }); setDet(null); }}>Reprogramar</Button>
              )}
              {!['atendida', 'cancelada', 'no_vino'].includes(det.estado) && (
                <button type="button" onClick={() => { const c = det; setDet(null); marcar(c, 'no_vino'); }}
                  style={{ border: 0, background: 'none', padding: 0, fontSize: 11.5, fontWeight: 700, color: '#dc2626', cursor: 'pointer' }}>Marcar «no vino»</button>
              )}
            </div>
          </div>
        )}
      </Modal>

      {/* ── Modal nueva/editar cita ── */}
      <Modal open={!!form} title={form?.id ? 'Editar cita' : 'Nueva cita'} onClose={guardando ? undefined : () => setForm(null)}
        footer={<>
          <Button onClick={() => setForm(null)} disabled={guardando}>Cancelar</Button>
          <Button variant="primary" onClick={guardar} disabled={guardando}>{guardando ? 'Guardando…' : 'Guardar cita'}</Button>
        </>}>
        {form && (
          <div style={{ display: 'grid', gap: 12 }}>
            {errorForm && <p style={{ margin: 0, color: '#dc2626', fontSize: 12.5, fontWeight: 600 }}>{errorForm}</p>}
            <Field label="Cliente">
              <input autoFocus value={form.cliente_nombre} onChange={(e) => buscarCliente(e.target.value)} placeholder="Nombre (busca en tus clientes)…" />
              {clientes.length > 0 && (
                <div style={{ border: '1px solid var(--line,#dde4ec)', borderRadius: 8, marginTop: 4, overflow: 'hidden' }}>
                  {clientes.map((cl) => (
                    <button key={cl.id} type="button"
                      onClick={() => { setForm((x) => ({ ...x, cliente_nombre: cl.nombre, customer_id: cl.id, numero: x.numero || cl.telefono || '' })); setClientes([]); }}
                      style={{ display: 'flex', width: '100%', gap: 8, justifyContent: 'space-between', alignItems: 'baseline', textAlign: 'left', border: 0, background: 'none', font: 'inherit', fontSize: 12.5, padding: '7px 10px', cursor: 'pointer', borderBottom: '1px solid var(--line,#eef2f7)' }}>
                      <span style={{ fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{cl.nombre}</span>
                      <span className="muted" style={{ fontSize: 11, whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}>{cl.telefono || cl.doc || ''}</span>
                    </button>
                  ))}
                </div>
              )}
            </Field>
            <Field label="WhatsApp (recibe confirmación y recordatorios)">
              <input value={form.numero} onChange={(e) => setForm({ ...form, numero: e.target.value })} placeholder="999888777 — vacío = sin recordatorios" />
            </Field>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
              <Field label="Servicio">
                <select value={form.service_id || ''} onChange={(e) => setForm({ ...form, service_id: Number(e.target.value) || null })}>
                  {servicios.length === 0 && <option value="">Sin servicios en el catálogo</option>}
                  {servicios.map((s) => <option key={s.id} value={s.id}>{s.nombre} — S/ {Number(s.precio).toFixed(2)}</option>)}
                </select>
              </Field>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                <Field label="Fecha"><input type="date" value={form.fecha} onChange={(e) => setForm({ ...form, fecha: e.target.value })} /></Field>
                <Field label="Hora"><input type="time" value={form.hora} onChange={(e) => setForm({ ...form, hora: e.target.value })} /></Field>
              </div>
            </div>
            {doctorUserId ? (
              <Field label="Doctor">
                <input value={doctorFijo ? `${doctorFijo.name}${doctorFijo.cmp ? ` · CMP ${doctorFijo.cmp}` : ''}` : 'Tú'} disabled />
              </Field>
            ) : doctores.length > 0 && (
              <Field label="Doctor (consulta médica — app Historia Clínica)">
                <select value={form.doctor_user_id || ''} onChange={(e) => setForm({ ...form, doctor_user_id: Number(e.target.value) || null })}>
                  <option value="">Sin doctor (servicio de mostrador)</option>
                  {doctores.map((d) => <option key={d.user_id} value={d.user_id}>{d.name}{d.cmp ? ` · CMP ${d.cmp}` : ''}</option>)}
                </select>
              </Field>
            )}
            {embedded && !form.doctor_user_id && doctores.length > 0 && (
              <p style={{ margin: 0, fontSize: 12, color: '#b45309', fontWeight: 600 }}>Sin doctor, la cita es de mostrador y no aparecerá en «Citas de hoy» del consultorio. Elige el doctor para que sea una consulta.</p>
            )}
            {form.doctor_user_id && ocupadas.length > 0 && (
              <p className="muted" style={{ margin: 0, fontSize: 11.5 }}>
                Horas ya tomadas ese día: {ocupadas.map((o) => (
                  <span key={o.id} style={{ fontWeight: 800, color: o.hora === form.hora ? '#dc2626' : 'inherit', marginRight: 6 }}>{o.hora}</span>
                ))}
              </p>
            )}
            {horaOcupada && <p style={{ margin: 0, color: '#dc2626', fontSize: 12.5, fontWeight: 600 }}>A las {form.hora} el doctor ya atiende a {horaOcupada.cliente_nombre}. Elige otra hora.</p>}
            <label style={{ display: 'flex', gap: 9, alignItems: 'flex-start', border: '1px solid rgba(0,166,81,.4)', background: 'rgba(0,166,81,.05)', borderRadius: 10, padding: '9px 12px', cursor: 'pointer' }}>
              <input type="checkbox" checked={form.recurrente} onChange={(e) => setForm({ ...form, recurrente: e.target.checked })}
                style={{ width: 16, height: 16, minHeight: 0, minWidth: 0, padding: 0, margin: '2px 0 0', flex: 'none', accentColor: '#00a651' }} />
              <span style={{ fontSize: 12.5 }}>
                <b>Tratamiento crónico: repetir cada 30 días.</b>
                <span className="muted" style={{ display: 'block', fontSize: 11.5 }}>Al marcar «Atendida», la próxima cita se agenda sola y el cliente recibe la fecha.</span>
              </span>
            </label>
            <Field label="Nota (opcional)">
              <input value={form.nota} onChange={(e) => setForm({ ...form, nota: e.target.value })} placeholder="Traer la ampolla comprada aquí…" />
            </Field>
          </div>
        )}
      </Modal>

      {/* ── Modal reprogramar ── */}
      <Modal open={!!repro} title={repro ? `Reprogramar — ${repro.nombre}` : ''} onClose={guardando ? undefined : () => setRepro(null)}
        footer={<>
          <Button onClick={() => setRepro(null)} disabled={guardando}>Cancelar</Button>
          <Button variant="primary" onClick={reprogramar} disabled={guardando}>{guardando ? 'Guardando…' : 'Reprogramar'}</Button>
        </>}>
        {repro && (
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
            <Field label="Nueva fecha"><input type="date" value={repro.fecha} onChange={(e) => setRepro({ ...repro, fecha: e.target.value })} /></Field>
            <Field label="Nueva hora"><input type="time" value={repro.hora} onChange={(e) => setRepro({ ...repro, hora: e.target.value })} /></Field>
            <p className="muted" style={{ gridColumn: '1 / -1', margin: 0, fontSize: 11.5 }}>El cliente recibe el cambio por WhatsApp y los recordatorios se reinician.</p>
          </div>
        )}
      </Modal>
    </section>
  );
}
