// ═══════════════════════════════════════════════════════════════════════════
// HISTORIA CLÍNICA / CONSULTORIO (app del hub «historia-clinica»)
// Cita (agenda) → consulta con nota SOAP → receta con firma adjunta + CMP
// alineada al stock del POS → «Enviar al POS» para cobrar con comprobante.
// ═══════════════════════════════════════════════════════════════════════════
import '../styles/vistas/historia-clinica.css';
import '../styles/vistas/comun-historia-clinica--product-catalog.css';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { apiFetch, fetchApiBlob, Button, Field, Modal, useToast, useDialog } from '../core/shared.jsx';
import AgendaServiciosView from './AgendaServiciosView.jsx';
import BarChart from '../components/charts/BarChart.jsx';
import { useRouteQuery, useRouteTab } from '../core/routeState.js';
import { setRouteDetailLabel } from '../core/microRouter.js';
import { usePermission } from '../core/permissions.js';

const soles = (v) => 'S/ ' + Number(v || 0).toFixed(2);
const CSS_HC = `
@keyframes hcSube { from { opacity: 0; transform: translateY(10px); } to { opacity: 1; transform: none; } }
.hc-anim { animation: hcSube .3s ease both; }
.hc-card { transition: transform .16s ease, box-shadow .16s ease; }
.hc-card:hover { transform: translateY(-2px); box-shadow: 0 8px 20px rgba(15,23,42,.10); }
@media (prefers-reduced-motion: reduce) { .hc-anim, .hc-card { animation: none !important; transition: none !important; } }
`;

export default function HistoriaClinicaView({ currentUser, toast: toastProp, navigate, vistaMenu, routeParams }) {
  const ft = useToast();
  const toast = toastProp || ft?.add || (() => {});
  const { dialog, dialogEl } = useDialog();

  const [estado, setEstado] = useState(null);          // { activa, perfil, puede_recetar }
  // Con menú propio en el sidebar (hc_dia/hc_recetas/hc_reporte/hc_perfil),
  // cada entrada fija su pantalla y las pestañas internas no se montan; la
  // consulta sigue abriéndose desde «Mi día» con su botón de volver.
  const [tab, setTab] = useState(vistaMenu || 'dia'); // dia | consulta | recetas | reporte | perfil
  const [dia, setDia] = useState({ citas: [], consultas_cita: [], abiertas: [], sin_doctor: [] });
  const [doctores, setDoctores] = useState([]);           // para asignar doctor a una cita de mostrador
  const [asignando, setAsignando] = useState(null);
  const [cargando, setCargando] = useState(false);

  // Consulta activa
  const [consultaId, setConsultaId] = useState(null);
  // ── Detalle en la URL ────────────────────────────────────────────────
  //   hc_dia/<consulta>                       consulta abierta desde Mi día
  //   historia_clinica/<paciente>/<consulta>  consulta abierta desde la ficha
  //   hc_recetas/<receta>                     receta abierta
  // La URL manda: F5, atrás/adelante y enlaces pegados restauran la pantalla.
  const rutaId = routeParams?.id, rutaSub = routeParams?.subId;
  const irA = (view, params, opts) => { if (typeof navigate === 'function') navigate(view, params, opts); };
  const rutaConsulta = (cid, cust) => {
    if (vistaMenu === 'paciente' && rutaId) irA('historia_clinica', { id: rutaId, subId: cid });
    else irA('hc_dia', { id: cid });
    void cust;
  };
  const volverDeConsulta = () => {
    if (vistaMenu === 'paciente' && rutaId) irA('historia_clinica', { id: rutaId });
    else irA('hc_dia');
  };
  const [consultaEstado, setConsultaEstado] = useState('abierta'); // abierta | cerrada (cerrada = solo lectura, receta permitida)
  const [hist, setHist] = useState(null);              // { paciente, historia, consultas, recetas }
  const [nota, setNota] = useState({ soap_s: '', soap_o: '', soap_a: '', soap_p: '', cie10: '', motivo: '' });
  const [antecedentes, setAntecedentes] = useState({ antecedentes: '', alergias: '', medicacion: '', notas: '' });
  const [editAnt, setEditAnt] = useState(false);
  const [signos, setSignos] = useState({ pa: '', fc: '', fr: '', temp: '', spo2: '', peso: '', talla: '' });
  // ── NTS N° 139-MINSA/2018/DAIN: ficha estructurada de la consulta ──
  //   tipoAtencion: externa (SOAP condensado) | emergencia (triaje) | hospitalizacion (evoluciones + epicrisis)
  //   ficha: anamnesis (enfermedad actual), examen físico (general + sistemas),
  //          diagnósticos CIE-10, plan de trabajo, emergencia, hospitalización, evoluciones.
  const FICHA_VACIA = () => ({
    enfermedad_actual: { tiempo: '', inicio: '', curso: '', relato: '' },
    examen_general: { estado_general: '', conciencia: '', piel_mucosas: '', otros: '' },
    examen_sistemas: { cabeza_cuello: '', torax_pulmones: '', cardiovascular: '', abdomen: '', genitourinario: '', extremidades: '', neurologico: '', otros: '' },
    diagnosticos: [],
    plan: { examenes_auxiliares: '', procedimientos: '', tratamiento: '', recomendaciones: '', interconsulta: '' },
    emergencia: { prioridad: '', hora_llegada: '', forma_llegada: '', estabilizacion: '', destino: '' },
    hospitalizacion: { fecha_ingreso: '', servicio: '', cama: '', epicrisis: '', fecha_alta: '', condicion_alta: '' },
    evoluciones: [],
  });
  const [tipoAtencion, setTipoAtencion] = useState('externa');
  const [ficha, setFicha2] = useState(FICHA_VACIA);
  const setFichaGrupo = (grupo, campo, valor) => setFicha2(f => ({ ...f, [grupo]: { ...(f[grupo] || {}), [campo]: valor } }));
  const setDx = (i, campo, valor) => setFicha2(f => ({ ...f, diagnosticos: f.diagnosticos.map((d, j) => (j === i ? { ...d, [campo]: valor } : d)) }));
  const addDx = () => setFicha2(f => ({ ...f, diagnosticos: [...f.diagnosticos, { cie10: '', descripcion: '', tipo: 'presuntivo' }] }));
  const delDx = (i) => setFicha2(f => ({ ...f, diagnosticos: f.diagnosticos.filter((_, j) => j !== i) }));
  const [nuevaEvolucion, setNuevaEvolucion] = useState('');
  const addEvolucion = () => {
    const nota = nuevaEvolucion.trim(); if (!nota) return;
    setFicha2(f => ({ ...f, evoluciones: [...(f.evoluciones || []), { fecha: new Date().toISOString().slice(0, 19).replace('T', ' '), nota, autor: currentUser?.name || '' }] }));
    setNuevaEvolucion('');
  };
  // Antecedentes complementarios de la historia (filiación, familiares, hábitos…).
  const [antJson, setAntJson] = useState({ ocupacion: '', estado_civil: '', sexo: '', residencia: '', grado_instruccion: '', familiares: '', fisiologicos: '', habitos: '', patologicos: '', quirurgicos: '', ginecoobstetricos: '', vacunas: '' });
  const imc = Number(signos.peso) > 0 && Number(signos.talla) > 0 ? (Number(signos.peso) / (Number(signos.talla) ** 2)).toFixed(1) : '';
  const edadDe = (fecha) => { if (!fecha) return ''; const n = new Date(fecha); if (Number.isNaN(n.getTime())) return ''; const h = new Date(); let e = h.getFullYear() - n.getFullYear(); if (h < new Date(h.getFullYear(), n.getMonth(), n.getDate())) e--; return e >= 0 ? `${e} años` : ''; };
  const [extras, setExtras] = useState({ examenes: '', descanso_dias: '', referencia: '', indicaciones: '', observaciones: '' });

  // Receta en construcción
  const [rxItems, setRxItems] = useState([]);          // { product_id, nombre, dosis, cantidad, precio, stock }
  const [rxIndicaciones, setRxIndicaciones] = useState('');
  const [busca, setBusca] = useState('');
  const [sugerencias, setSugerencias] = useState([]);
  const buscaTimer = useRef(null);

  // Recetas emitidas
  const [recetas, setRecetas] = useState([]);
  const [recetaVer, setRecetaVer] = useState(null);    // detalle de /hc/recetas/{id}

  // Tareas y reporte
  const [nuevaTarea, setNuevaTarea] = useState('');
  const [subiendo, setSubiendo] = useState(false);
  const adjuntoRef = useRef(null);
  const adjuntoTareaRef = useRef(0);       // tarea a la que pertenece el archivo elegido
  const [reporte, setReporte] = useState(null);
  // Filtros del reporte en la URL ('hc_reporte?desde=…&hasta=…&doctor_user_id=…&estado=…').
  const [rango, setRango] = useRouteQuery({
    routeParams, navigate: vistaMenu === 'reporte' ? navigate : undefined, view: 'hc_reporte',
    defaults: {
      desde: new Date(new Date().getFullYear(), new Date().getMonth(), 1).toISOString().slice(0, 10),
      hasta: new Date().toISOString().slice(0, 10),
      doctor_user_id: '', estado: '', q: '', tipo_atencion: '', page: '1', per_page: '20',
    },
  });
  // Sub-pestañas del reporte en la ruta: hc_reporte (registro) | hc_reporte/graficos | hc_reporte/tablas
  const [subRep, setSubRep] = useRouteTab({ routeParams, navigate: vistaMenu === 'reporte' ? navigate : undefined, view: 'hc_reporte', tabs: ['registro', 'graficos', 'tablas'], defaultTab: 'registro' });
  // Registro (histórico de atenciones) paginado en el servidor.
  const [histRows, setHistRows] = useState([]);
  const [histMeta, setHistMeta] = useState({ total: 0, page: 1, pages: 1, per_page: 20 });
  const [histCargando, setHistCargando] = useState(false);
  const cargarHistorico = async (f = rango) => {
    setHistCargando(true);
    try {
      const qs = new URLSearchParams(Object.entries(f).filter(([, v]) => String(v ?? '') !== '')).toString();
      const r = await apiFetch(`/hc/consultas${qs ? `?${qs}` : ''}`);
      setHistRows(r?.items || []);
      setHistMeta({ total: Number(r?.total || 0), page: Number(r?.page || 1), pages: Number(r?.pages || 1), per_page: Number(r?.per_page || 20) });
    } catch (e) { toast?.(e.message, 'error'); }
    finally { setHistCargando(false); }
  };
  const rangoKey = Object.values(rango).join('|');
  useEffect(() => {
    if (tab !== 'reporte') return;
    const t = setTimeout(() => { if (subRep === 'registro') cargarHistorico(rango); }, 350);
    return () => clearTimeout(t);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rangoKey, tab, subRep]);
  const patchRango = (p) => setRango(r => ({ ...r, ...p, page: p.page ?? '1' }));
  // Capacidades por ACCIÓN, no por nombre de rol: un rol propio («Vendedor
  // botica lima», «Médico turno») con hc:consultar es doctor a efectos de la
  // pantalla, y quien tiene ficha en hc_medicos también. Admin: rol admin o
  // lo que diga el backend (mi-dia.es_admin).
  const permHc = usePermission(currentUser);
  const rolHc = String(currentUser?.role || '').toLowerCase();
  const esAdminHc = permHc.isAdmin || ['admin', 'administrador', 'superadmin'].includes(rolHc) || !!dia?.es_admin;
  const esDoctor = rolHc === 'dr' || !!estado?.perfil || permHc.can('hc:consultar');

  // Ficha del paciente (historia_clinica/:customerId): lectura de su historia,
  // consultas, recetas y tareas, con «Nueva consulta» para el doctor.
  const pacienteId = vistaMenu === 'paciente' ? routeParams?.id : null;
  const [fichaPaciente, setFichaPaciente] = useState(null);
  useEffect(() => {
    if (!pacienteId) { setFichaPaciente(null); return; }
    let vivo = true;
    apiFetch(`/hc/historia/${pacienteId}`).then((h) => { if (vivo) setFichaPaciente(h); }).catch((e) => { if (vivo) { setFichaPaciente({ error: e.message }); } });
    return () => { vivo = false; };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pacienteId, consultaId]);

  // Perfil médico
  const [perfil, setPerfil] = useState({ cmp: '', especialidad: '', firma_b64: '' });

  // Cambio de acceso del sidebar (hc_dia → hc_recetas) o retroceso a la URL
  // sin detalle: la pestaña sigue a la ruta.
  useEffect(() => {
    if (!vistaMenu) return;
    const conDetalle = (vistaMenu === 'dia' && /^\d+$/.test(String(rutaId || ''))) || (vistaMenu === 'paciente' && /^\d+$/.test(String(rutaSub || '')));
    if (!conDetalle && tab === 'consulta') { setTab(vistaMenu); setConsultaId(null); if (vistaMenu === 'dia') cargarDia(); return; }
    if (!conDetalle && tab !== vistaMenu) setTab(vistaMenu);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [vistaMenu, rutaId, rutaSub]);

  const cargarEstado = useCallback(async () => {
    try {
      const r = await apiFetch('/hc/estado');
      setEstado(r);
      if (r?.perfil) setPerfil({ cmp: r.perfil.cmp || '', especialidad: r.perfil.especialidad || '', firma_b64: r.perfil.firma_b64 || '' });
    } catch { setEstado({ activa: false }); }
  }, []);

  const cargarDia = useCallback(async () => {
    try { setDia(await apiFetch('/hc/mi-dia')); } catch (e) { toast?.(e.message, 'error'); }
  }, [toast]);
  useEffect(() => { apiFetch('/hc/doctores').then((r) => setDoctores(r?.items || [])).catch(() => setDoctores([])); }, []);
  // Cita de hoy sin doctor → se le asigna uno (el doctor se la toma; el admin elige).
  const asignarDoctor = async (cita, doctorId) => {
    setAsignando(cita.id);
    try {
      await apiFetch(`/hc/citas/${cita.id}/doctor`, { method: 'POST', body: JSON.stringify(doctorId ? { doctor_user_id: doctorId } : {}) });
      toast?.('Doctor asignado. La cita ya es una consulta de hoy.', 'success');
      await cargarDia();
    } catch (e) { toast?.(e.message || 'No se pudo asignar el doctor.', 'error'); }
    finally { setAsignando(null); }
  };

  // Filtros y paginación de Recetas en la URL ('hc_recetas?q=…&estado=emitida&page=2').
  const RECETAS_DEF = { q: '', estado: '', desde: '', hasta: '', doctor_user_id: '', page: '1', per_page: '20' };
  const [fRec, setFRec] = useRouteQuery({ routeParams, navigate: vistaMenu === 'recetas' ? navigate : undefined, view: 'hc_recetas', defaults: RECETAS_DEF });
  const [recetasMeta, setRecetasMeta] = useState({ total: 0, page: 1, pages: 1, per_page: 20 });
  const [recetasCargando, setRecetasCargando] = useState(false);
  const cargarRecetas = useCallback(async (f = fRec) => {
    setRecetasCargando(true);
    try {
      const qs = new URLSearchParams(Object.entries(f).filter(([, v]) => String(v ?? '') !== '')).toString();
      const r = await apiFetch(`/hc/recetas${qs ? `?${qs}` : ''}`);
      setRecetas(r?.items || []);
      setRecetasMeta({ total: Number(r?.total || 0), page: Number(r?.page || 1), pages: Number(r?.pages || 1), per_page: Number(r?.per_page || 20) });
    } catch (e) { toast?.(e.message, 'error'); }
    finally { setRecetasCargando(false); }
  }, [toast, fRec]);
  const recetasKey = Object.values(fRec).join('|');
  // Cada cambio de filtro/página en la URL recarga; el buscador espera 350 ms.
  useEffect(() => {
    if (tab !== 'recetas') return;
    const t = setTimeout(() => cargarRecetas(fRec), 350);
    return () => clearTimeout(t);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recetasKey, tab]);
  const patchRec = (p) => setFRec(f => ({ ...f, ...p, page: p.page ?? '1' }));

  useEffect(() => { cargarEstado(); cargarDia(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, []);
  useEffect(() => { if (tab === 'reporte') cargarReporte(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [tab]);

  // ── Buscar medicamentos (regla de stock del POS) ──────────────────────────
  useEffect(() => {
    if (buscaTimer.current) clearTimeout(buscaTimer.current);
    if (busca.trim().length < 2) { setSugerencias([]); return; }
    buscaTimer.current = setTimeout(async () => {
      try { const r = await apiFetch(`/hc/productos?q=${encodeURIComponent(busca.trim())}`); setSugerencias(r?.items || []); }
      catch { setSugerencias([]); }
    }, 280);
    return () => { if (buscaTimer.current) clearTimeout(buscaTimer.current); };
  }, [busca]);

  const abrirConsulta = async ({ cita_id, customer_id, consulta_id }, opts = {}) => {
    setCargando(true);
    try {
      let cid = consulta_id, cust = customer_id;
      if (!cid) {
        const r = await apiFetch('/hc/consultas/iniciar', { method: 'POST', body: JSON.stringify({ cita_id, customer_id }) });
        cid = r.consulta_id; cust = r.customer_id;
      }
      const h = await apiFetch(`/hc/historia/${cust}`);
      setHist(h);
      setAntecedentes({
        antecedentes: h?.historia?.antecedentes || '',
        alergias: h?.historia?.alergias || '',
        medicacion: h?.historia?.medicacion || '',
        notas: h?.historia?.notas || '',
      });
      const c = (h?.consultas || []).find(x => Number(x.id) === Number(cid));
      setNota({
        soap_s: c?.soap_s || '', soap_o: c?.soap_o || '', soap_a: c?.soap_a || '',
        soap_p: c?.soap_p || '', cie10: c?.cie10 || '', motivo: c?.motivo || '',
      });
      let sg = {};
      try { sg = c?.signos_json ? JSON.parse(c.signos_json) : {}; } catch {}
      setSignos({ pa: sg.pa || '', fc: sg.fc || '', fr: sg.fr || '', temp: sg.temp || '', spo2: sg.spo2 || '', peso: sg.peso || '', talla: sg.talla || '' });
      let fj = {};
      try { fj = c?.ficha_json ? JSON.parse(c.ficha_json) : {}; } catch {}
      const base = FICHA_VACIA();
      setFicha2({ ...base, ...fj, enfermedad_actual: { ...base.enfermedad_actual, ...(fj.enfermedad_actual || {}) }, examen_general: { ...base.examen_general, ...(fj.examen_general || {}) },
        examen_sistemas: { ...base.examen_sistemas, ...(fj.examen_sistemas || {}) }, plan: { ...base.plan, ...(fj.plan || {}) }, emergencia: { ...base.emergencia, ...(fj.emergencia || {}) },
        hospitalizacion: { ...base.hospitalizacion, ...(fj.hospitalizacion || {}) }, diagnosticos: Array.isArray(fj.diagnosticos) ? fj.diagnosticos : [], evoluciones: Array.isArray(fj.evoluciones) ? fj.evoluciones : [] });
      setTipoAtencion(['externa', 'emergencia', 'hospitalizacion'].includes(c?.tipo_atencion) ? c.tipo_atencion : 'externa');
      let aj = {};
      try { aj = h?.historia?.antecedentes_json ? JSON.parse(h.historia.antecedentes_json) : {}; } catch {}
      setAntJson(x => ({ ...x, ...Object.fromEntries(Object.keys(x).map(k => [k, aj[k] || ''])) }));
      setExtras({ examenes: c?.examenes || '', descanso_dias: c?.descanso_dias || '', referencia: c?.referencia || '', indicaciones: c?.indicaciones || '', observaciones: c?.observaciones || '' });
      setConsultaId(cid);
      setConsultaEstado(c?.estado === 'cerrada' ? 'cerrada' : 'abierta');
      setRxItems([]); setRxIndicaciones(''); setBusca(''); setSugerencias([]);
      setTab('consulta');
      const nombrePac = h?.paciente?.customer_name || '';
      setRouteDetailLabel(`hc_dia/${cid}`, `Consulta #${cid}${nombrePac ? ` · ${nombrePac}` : ''}`);
      if (cust) setRouteDetailLabel(`historia_clinica/${cust}`, nombrePac || `Paciente #${cust}`);
      setRouteDetailLabel(`historia_clinica/${cust}/${cid}`, `Consulta #${cid}`);
      if (!opts.desdeRuta) rutaConsulta(cid, cust);
    } catch (e) { toast?.(e.message, 'error'); }
    finally { setCargando(false); }
  };

  // URL → consulta abierta (F5, atrás/adelante, enlace pegado).
  useEffect(() => {
    let cid = null;
    if (vistaMenu === 'dia' && /^\d+$/.test(String(rutaId || ''))) cid = Number(rutaId);
    if (vistaMenu === 'paciente' && /^\d+$/.test(String(rutaSub || ''))) cid = Number(rutaSub);
    if (!cid || Number(consultaId) === cid) return;
    (async () => {
      try {
        const c = await apiFetch(`/hc/consultas/${cid}`);
        await abrirConsulta({ consulta_id: c.id, customer_id: c.customer_id, cita_id: c.cita_id }, { desdeRuta: true });
      } catch (e) { toast?.(e.message || 'No se pudo abrir la consulta.', 'error'); volverDeConsulta(); }
    })();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [vistaMenu, rutaId, rutaSub]);

  // Reabrir una consulta cerrada (se corrigió algo, faltó anotar): vuelve a
  // editable; la cita sigue atendida.
  const reabrirConsulta = async () => {
    try {
      await apiFetch(`/hc/consultas/${consultaId}`, { method: 'POST', body: JSON.stringify({ ...nota, ...extras, signos: { ...signos, imc }, reabrir: true, tipo_atencion: tipoAtencion, ficha }) });
      setConsultaEstado('abierta');
      toast?.('Consulta reabierta.', 'success');
      cargarDia();
    } catch (e) { toast?.(e.message, 'error'); }
  };

  const guardarConsulta = async (cerrar = false) => {
    if (!consultaId) return;
    try {
      await apiFetch(`/hc/consultas/${consultaId}`, { method: 'POST', body: JSON.stringify({ ...nota, ...extras, signos: { ...signos, imc }, cerrar, tipo_atencion: tipoAtencion, ficha }) });
      toast?.(cerrar ? 'Consulta cerrada.' : 'Consulta guardada.', 'success');
      if (cerrar) { setConsultaId(null); cargarDia(); if (typeof navigate === 'function') volverDeConsulta(); else setTab('dia'); }
    } catch (e) { toast?.(e.message, 'error'); }
  };

  const guardarAntecedentes = async () => {
    if (!hist?.paciente?.id) return;
    try {
      await apiFetch(`/hc/historia/${hist.paciente.id}`, { method: 'POST', body: JSON.stringify({ ...antecedentes, antecedentes_json: antJson }) });
      setEditAnt(false); toast?.('Antecedentes guardados.', 'success');
    } catch (e) { toast?.(e.message, 'error'); }
  };

  const agregarRx = (p) => {
    if (p.bloqueado) { toast?.('Bloqueado por alerta DIGEMID: no se puede recetar de tu stock.', 'warning'); return; }
    if (rxItems.some(i => i.product_id === p.id)) return;
    setRxItems(items => [...items, {
      product_id: p.id, nombre: p.name, dosis: '', cantidad: 1,
      precio: Number(p.price) || 0, stock: Number(p.stock_pos) || 0,
    }]);
    setBusca(''); setSugerencias([]);
  };

  const emitirReceta = async () => {
    if (!rxItems.length) { toast?.('Agrega al menos un medicamento.', 'warning'); return; }
    if (!estado?.puede_recetar) {
      await dialog.alert({ icon: '✍️', title: 'Falta tu perfil médico', text: 'Para firmar recetas registra tu CMP y sube tu firma (pestaña Mi perfil).' });
      return;
    }
    const seguro = await dialog.confirm({
      title: 'Firmar y emitir receta',
      text: `Se emitirá con tu firma adjunta y CMP ${estado?.perfil?.cmp}. ${rxItems.length} medicamento(s).`,
    });
    if (!seguro) return;
    try {
      const r = await apiFetch('/hc/recetas', {
        method: 'POST',
        body: JSON.stringify({ consulta_id: consultaId, items: rxItems, indicaciones: rxIndicaciones }),
      });
      toast?.(`Receta ${r?.receta?.codigo || ''} emitida.`, 'success');
      setRxItems([]); setRxIndicaciones('');
      setRecetaVer(r);
    } catch (e) { toast?.(e.message, 'error'); }
  };

  // Plantillas rápidas: precargan SOAP + CIE-10 (editables).
  const PLANTILLAS = [
    { n: 'Faringitis aguda', cie10: 'J02.9', s: 'Dolor de garganta y fiebre.', o: 'Faringe eritematosa.', a: 'Faringitis aguda.', p: 'Tratamiento sintomático 5 días; control si persiste fiebre.' },
    { n: 'IRA no complicada', cie10: 'J06.9', s: 'Tos, congestión nasal, malestar.', o: 'Vías aéreas superiores congestivas, sin dificultad respiratoria.', a: 'Infección respiratoria aguda alta.', p: 'Sintomáticos, hidratación, signos de alarma explicados.' },
    { n: 'Control HTA', cie10: 'I10', s: 'Asintomático, acude a control.', o: 'PA registrada en triaje.', a: 'Hipertensión esencial en control.', p: 'Continuar tratamiento; control en 30 días.' },
    { n: 'Gastritis', cie10: 'K29.7', s: 'Epigastralgia postprandial.', o: 'Abdomen blando, dolor epigástrico leve.', a: 'Gastritis no especificada.', p: 'Dieta, evitar irritantes; tratamiento 14 días.' },
  ];
  const aplicarPlantilla = (t) => setNota(n => ({ ...n, cie10: t.cie10, soap_s: n.soap_s || t.s, soap_o: n.soap_o || t.o, soap_a: n.soap_a || t.a, soap_p: n.soap_p || t.p }));

  const programarControl = async () => {
    const dias = await dialog.prompt({ title: 'Programar control', label: 'Dentro de cuántos días', type: 'number' });
    if (dias == null || dias === '') return;
    try {
      const r = await apiFetch(`/hc/consultas/${consultaId}/control`, { method: 'POST', body: JSON.stringify({ dias: Number(dias) }) });
      toast?.(`Control agendado para el ${r.fecha} a las ${r.hora} (con recordatorio WhatsApp si hay número).`, 'success');
    } catch (e) { toast?.(e.message, 'error'); }
  };

  const constanciaHtml = (titulo, cuerpo) => {
    const esc = (v) => String(v ?? '').replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
    const per = estado?.perfil || {};
    return `
      <div style="font-family:Arial,sans-serif;color:#0f172a;max-width:520px;margin:0 auto;padding:14px;">
        <div style="border-bottom:3px solid #067a6f;padding-bottom:8px;font-size:16px;font-weight:800;color:#067a6f;">${esc(titulo)}</div>
        <div style="font-size:12.5px;margin-top:10px;"><b>Paciente:</b> ${esc(hist?.paciente?.customer_name || '—')} · ${new Date().toLocaleDateString('es-PE')}</div>
        <div style="font-size:13px;margin-top:12px;white-space:pre-line;">${esc(cuerpo)}</div>
        <div style="text-align:center;margin-top:34px;display:inline-block;">
          ${per.firma_b64 ? `<img src="data:image/png;base64,${per.firma_b64}" style="max-width:170px;max-height:56px;object-fit:contain;" alt="firma">` : ''}
          <div style="border-top:1px solid #334155;padding-top:4px;font-size:11.5px;"><b>${esc(currentUser?.name || '')}</b><br>CMP ${esc(per.cmp || '')}${per.especialidad ? ' · ' + esc(per.especialidad) : ''}</div>
        </div>
      </div>`;
  };
  // ── Impresión de la historia clínica (NTS 139-MINSA) ──────────────────
  // historiaHtml(datos, soloConsultaId?) arma filiación, antecedentes y cada
  // consulta con sus cuatro bloques; se usa para imprimir la historia entera
  // desde la ficha del paciente o una sola consulta desde la atención.
  const historiaHtml = (datos, soloConsultaId = null) => {
    const esc = (v) => String(v ?? '').replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
    const parse = (j) => { try { return j ? JSON.parse(j) : {}; } catch { return {}; } };
    const pac = datos?.paciente || {};
    const h = datos?.historia || {};
    const aj = parse(h.antecedentes_json);
    const consultas = (datos?.consultas || []).filter(c => !soloConsultaId || Number(c.id) === Number(soloConsultaId)).slice().sort((a, b) => new Date(a.created_at) - new Date(b.created_at));
    const recetasPorConsulta = {};
    (datos?.recetas || []).forEach(r => { if (r.consulta_id) (recetasPorConsulta[r.consulta_id] = recetasPorConsulta[r.consulta_id] || []).push(r); });
    const fila = (k, v) => (v ? `<div><b>${esc(k)}:</b> ${esc(v)}</div>` : '');
    const bloque = (t, inner) => inner.trim() ? `<div class="bl"><div class="bt">${esc(t)}</div>${inner}</div>` : '';
    const TIPO = { externa: 'Consulta externa', emergencia: 'Emergencia', hospitalizacion: 'Hospitalización' };
    const consultaHtml = (c) => {
      const f = parse(c.ficha_json), sg = parse(c.signos_json);
      const ea = f.enfermedad_actual || {}, eg = f.examen_general || {}, es = f.examen_sistemas || {}, pl = f.plan || {}, em = f.emergencia || {}, ho = f.hospitalizacion || {};
      const dx = (f.diagnosticos || []).map(d => `${d.cie10 || ''} ${d.descripcion || ''} (${d.tipo || 'presuntivo'})`.trim()).join('; ') || c.cie10 || '';
      const vit = [['PA', sg.pa], ['FC', sg.fc], ['FR', sg.fr], ['T°', sg.temp], ['SpO₂', sg.spo2], ['Peso', sg.peso], ['Talla', sg.talla], ['IMC', sg.imc]].filter(([, v]) => v).map(([k, v]) => `${k} ${esc(v)}`).join(' · ');
      const rx = (recetasPorConsulta[c.id] || []).map(r => `${r.codigo} (${r.estado})`).join(', ');
      return `<div class="consulta">
        <div class="ch"><b>Consulta #${c.id}</b> · ${esc(new Date(c.created_at).toLocaleString('es-PE'))} · ${esc(TIPO[c.tipo_atencion] || 'Consulta externa')} · ${esc(c.doctor || c.doctor_nombre || '')} · <i>${esc(c.estado)}</i></div>
        ${bloque('1. Anamnesis', fila('Motivo', c.motivo) + fila('Tiempo de enfermedad', ea.tiempo) + fila('Inicio', ea.inicio) + fila('Curso', ea.curso) + fila('Enfermedad actual', ea.relato) + fila('S (subjetivo)', c.soap_s))}
        ${bloque('2. Examen físico', fila('Funciones vitales', vit) + fila('Estado general', eg.estado_general) + fila('Conciencia', eg.conciencia) + fila('Piel y mucosas', eg.piel_mucosas) + fila('Cabeza y cuello', es.cabeza_cuello) + fila('Tórax y pulmones', es.torax_pulmones) + fila('Cardiovascular', es.cardiovascular) + fila('Abdomen', es.abdomen) + fila('Genitourinario', es.genitourinario) + fila('Extremidades', es.extremidades) + fila('Neurológico', es.neurologico) + fila('Otros', es.otros) + fila('O (objetivo)', c.soap_o))}
        ${bloque('3. Análisis y plan', fila('Diagnósticos', dx) + fila('A (análisis)', c.soap_a) + fila('Exámenes auxiliares', c.examenes) + fila('Procedimientos', pl.procedimientos) + fila('Tratamiento', pl.tratamiento) + fila('Indicaciones', c.indicaciones) + fila('Recomendaciones', pl.recomendaciones) + fila('Referencia', c.referencia) + fila('Descanso médico', c.descanso_dias ? `${c.descanso_dias} día(s)` : '') + fila('Receta', rx) + fila('P (plan)', c.soap_p))}
        ${c.tipo_atencion === 'emergencia' ? bloque('4. Emergencia', fila('Prioridad', em.prioridad) + fila('Hora de llegada', em.hora_llegada) + fila('Forma de llegada', em.forma_llegada) + fila('Estabilización', em.estabilizacion) + fila('Destino', em.destino)) : ''}
        ${c.tipo_atencion === 'hospitalizacion' ? bloque('4. Hospitalización', fila('Ingreso', ho.fecha_ingreso) + fila('Servicio', ho.servicio) + fila('Cama', ho.cama) + (f.evoluciones || []).map(ev => `<div><b>Evolución ${esc(ev.fecha)}${ev.autor ? ' · ' + esc(ev.autor) : ''}:</b> ${esc(ev.nota)}</div>`).join('') + fila('Alta', ho.fecha_alta) + fila('Condición al alta', ho.condicion_alta) + fila('Epicrisis', ho.epicrisis)) : ''}
        ${fila('Observaciones', c.observaciones)}
      </div>`;
    };
    const per = estado?.perfil || {};
    return `<style>
      body{font-family:Arial,sans-serif;color:#0f172a;margin:0;padding:18px 22px;font-size:12px;line-height:1.4}
      .hd{border-bottom:3px solid #067a6f;padding-bottom:8px;display:flex;justify-content:space-between;align-items:flex-end;gap:12px}
      .hd h1{margin:0;font-size:17px;color:#067a6f}.hd small{color:#64748b}
      .fil{display:grid;grid-template-columns:repeat(3,1fr);gap:3px 14px;margin:10px 0;padding:8px 10px;border:1px solid #cbd5e1;border-radius:8px}
      .bl{margin:6px 0 0;padding-left:10px;border-left:3px solid #e2e8f0}.bt{font-weight:800;font-size:11px;text-transform:uppercase;letter-spacing:.04em;color:#334155;margin-bottom:2px}
      .consulta{margin-top:12px;padding-top:8px;border-top:1px dashed #94a3b8;page-break-inside:avoid}.ch{font-size:12.5px;margin-bottom:4px}
      .firma{margin-top:30px;display:inline-block;text-align:center}.firma div{border-top:1px solid #334155;padding-top:4px;font-size:11px}
      @media print{@page{margin:14mm}}
    </style>
    <div class="hd"><div><h1>HISTORIA CLÍNICA${soloConsultaId ? ' · CONSULTA' : ''}</h1><small>NTS N° 139-MINSA/2018/DAIN · impreso el ${esc(new Date().toLocaleString('es-PE'))}</small></div><div><small>${esc(currentUser?.company?.nombre_comercial || currentUser?.company_name || '')}</small></div></div>
    <div class="fil">
      <div><b>Paciente:</b> ${esc(pac.customer_name || '—')}</div><div><b>DNI:</b> ${esc(pac.customer_document || '—')}</div><div><b>Edad:</b> ${esc(edadDe(pac.birth_date) || '—')}</div>
      <div><b>Sexo:</b> ${esc(aj.sexo === 'F' ? 'Femenino' : aj.sexo === 'M' ? 'Masculino' : '—')}</div><div><b>Ocupación:</b> ${esc(aj.ocupacion || '—')}</div><div><b>Estado civil:</b> ${esc(aj.estado_civil || '—')}</div>
      <div><b>Residencia:</b> ${esc(aj.residencia || pac.address || '—')}</div><div><b>Teléfono:</b> ${esc(pac.phone || '—')}</div><div><b>Historia N°:</b> ${esc(h.id || '—')}</div>
    </div>
    ${soloConsultaId ? '' : bloque('Antecedentes', fila('Personales / patológicos', h.antecedentes) + fila('Alergias', h.alergias) + fila('Medicación actual', h.medicacion) + fila('Quirúrgicos', aj.quirurgicos) + fila('Familiares', aj.familiares) + fila('Fisiológicos y hábitos', aj.habitos) + fila('Gineco-obstétricos / vacunas', aj.ginecoobstetricos) + fila('Nota', h.notas))}
    ${consultas.length ? consultas.map(consultaHtml).join('') : '<p><i>Sin consultas registradas.</i></p>'}
    <div class="firma">${per.firma_b64 ? `<img src="data:image/png;base64,${per.firma_b64}" style="max-width:170px;max-height:56px;object-fit:contain;display:block;margin:0 auto" alt="firma">` : ''}<div><b>${esc(currentUser?.name || '')}</b>${per.cmp ? `<br>CMP ${esc(per.cmp)}` : ''}${per.especialidad ? ' · ' + esc(per.especialidad) : ''}</div></div>`;
  };
  const abrirImpresion = (titulo, html) => {
    const w = window.open('', '_blank', 'width=860,height=900');
    if (!w) { toast?.('El navegador bloqueó la ventana de impresión.', 'warning'); return; }
    // El título lleva el nombre del paciente: sin escapar, un `</title><script>`
    // rompía el contexto y ejecutaba en el origen de la app (auditoría · C-06).
    w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>${esc(titulo)}</title></head><body>${html}<script>setTimeout(() => window.print(), 400);</` + `script></body></html>`);
    w.document.close();
  };
  const imprimirHistoria = () => { if (fichaPaciente && !fichaPaciente.error) abrirImpresion(`Historia clínica · ${fichaPaciente.paciente?.customer_name || ''}`, historiaHtml(fichaPaciente)); };
  const imprimirConsultaActual = async () => {
    if (!hist?.paciente?.id || !consultaId) return;
    try {
      // Se relee la historia para imprimir lo GUARDADO (no lo que aún está en pantalla sin guardar).
      const datos = await apiFetch(`/hc/historia/${hist.paciente.id}`);
      abrirImpresion(`Consulta #${consultaId}`, historiaHtml(datos, consultaId));
    } catch (e) { toast?.(e.message, 'error'); }
  };

  const imprimirConstancia = (titulo, cuerpo) => {
    const w = window.open('', '_blank', 'width=640,height=760');
    if (!w) { toast?.('El navegador bloqueó la ventana de impresión.', 'warning'); return; }
    w.document.write(`<!doctype html><html><head><title>${titulo}</title></head><body>${constanciaHtml(titulo, cuerpo)}<script>setTimeout(() => window.print(), 350);</` + `script></body></html>`);
    w.document.close();
  };
  const imprimirDescanso = () => {
    const d = Number(extras.descanso_dias) || 0;
    if (!d) { toast?.('Indica los días de descanso.', 'warning'); return; }
    imprimirConstancia('CONSTANCIA DE DESCANSO MÉDICO',
      `Se otorga descanso médico por ${d} día(s) a partir de la fecha, por indicación médica.${nota.cie10 ? `\nDx: ${nota.cie10}` : ''}`);
  };
  const imprimirExamenes = () => {
    if (!extras.examenes.trim()) { toast?.('Escribe los exámenes solicitados.', 'warning'); return; }
    imprimirConstancia('ORDEN DE EXÁMENES', extras.examenes);
  };

  const recargarHistoria = async () => {
    if (!hist?.paciente?.id) return;
    try { setHist(await apiFetch(`/hc/historia/${hist.paciente.id}`)); } catch {}
  };

  const crearTarea = async () => {
    const d = nuevaTarea.trim();
    if (!d) return;
    try {
      await apiFetch('/hc/tareas', { method: 'POST', body: JSON.stringify({ consulta_id: consultaId, customer_id: hist?.paciente?.id, descripcion: d }) });
      setNuevaTarea(''); toast?.('Tarea agregada.', 'success'); recargarHistoria();
    } catch (e) { toast?.(e.message, 'error'); }
  };

  const toggleTarea = async (t) => {
    try {
      await apiFetch(`/hc/tareas/${t.id}/estado`, { method: 'POST', body: JSON.stringify({ cumplida: t.estado !== 'cumplida' }) });
      recargarHistoria();
    } catch (e) { toast?.(e.message, 'error'); }
  };

  const pedirAdjunto = (tareaId = 0) => { adjuntoTareaRef.current = tareaId; adjuntoRef.current?.click(); };
  const subirAdjunto = async (e) => {
    const f = e.target.files?.[0]; e.target.value = '';
    if (!f) return;
    if (f.size > 10 * 1024 * 1024) { toast?.('Máximo 10 MB por archivo.', 'warning'); return; }
    setSubiendo(true);
    try {
      const fd = new FormData();
      fd.append('file', f);
      if (consultaId) fd.append('consulta_id', consultaId);
      if (hist?.paciente?.id) fd.append('customer_id', hist.paciente.id);
      if (adjuntoTareaRef.current) fd.append('tarea_id', adjuntoTareaRef.current);
      await apiFetch('/hc/adjuntos', { method: 'POST', body: fd });
      toast?.('Archivo guardado en la historia.', 'success');
      recargarHistoria();
    } catch (e2) { toast?.(e2.message, 'error'); }
    finally { setSubiendo(false); adjuntoTareaRef.current = 0; }
  };

  const abrirAdjunto = async (a) => {
    try {
      const { blob } = await fetchApiBlob(`/hc/adjuntos/${a.id}/descargar`, a.nombre);
      const url = URL.createObjectURL(blob);
      window.open(url, '_blank', 'noopener,noreferrer');
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    } catch (e) { toast?.(e.message, 'error'); }
  };

  const cargarReporte = async (r = rango) => {
    try {
      const qs = new URLSearchParams(Object.entries(r).filter(([, v]) => String(v ?? '') !== '')).toString();
      setReporte(await apiFetch(`/hc/reporte?${qs}`));
    } catch (e) { toast?.(e.message, 'error'); }
  };

  const avisarReceta = async (id) => {
    try {
      const r = await apiFetch(`/hc/recetas/${id}/avisar`, { method: 'POST' });
      toast?.(`Aviso de receta lista enviado al WhatsApp del paciente (+${r.numero}).`, 'success');
    } catch (e) { toast?.(e.message, 'error'); }
  };

  const recordarTareasWa = async () => {
    if (!hist?.paciente?.id) return;
    try {
      const r = await apiFetch(`/hc/historia/${hist.paciente.id}/recordar-tareas`, { method: 'POST' });
      toast?.(`Recordatorio de ${r.tareas} tarea(s) enviado por WhatsApp.`, 'success');
    } catch (e) { toast?.(e.message, 'error'); }
  };

  const imprimirReporte = () => {
    if (!reporte) return;
    const esc = (v) => String(v ?? '').replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
    const k = reporte.kpis;
    const filaDr = (reporte.por_doctor || []).map(d =>
      `<tr><td>${esc(d.doctor || 'Doctor')}</td><td class="r">${d.consultas}</td><td class="r">${d.recetas}</td><td class="r">${d.dispensadas}</td><td class="r">S/ ${Number(d.ingresos).toFixed(2)}</td></tr>`).join('');
    const filaMed = (reporte.farmacia?.top_medicamentos || []).map(m =>
      `<tr><td>${esc(m.nombre)}</td><td class="r">${m.recetas}</td><td class="r">${Number(m.unidades)}</td><td class="r">${m.stock_actual ?? '—'}${m.por_quebrar ? ' ⚠' : ''}</td></tr>`).join('');
    const html = `<div style="font-family:Arial,sans-serif;color:#0f172a;max-width:680px;margin:0 auto;padding:12px;">
      <div style="border-bottom:3px solid #067a6f;padding-bottom:8px;">
        <div style="font-size:17px;font-weight:800;color:#067a6f;">${reporte.solo_mias ? 'MI PRODUCCIÓN — CONSULTORIO' : 'REPORTE DEL CONSULTORIO'}</div>
        <div style="font-size:11px;color:#64748b;">${reporte.desde} → ${reporte.hasta} · impreso ${new Date().toLocaleString('es-PE')}</div>
      </div>
      <table style="width:100%;border-collapse:collapse;font-size:12px;margin-top:10px;">
        <tr><td><b>Consultas</b></td><td class="r">${k.consultas} (${k.cerradas} cerradas)</td><td><b>Pacientes</b></td><td class="r">${k.pacientes}</td></tr>
        <tr><td><b>Recetas</b></td><td class="r">${k.recetas} (${k.dispensadas} dispensadas)</td><td><b>Ingresos</b></td><td class="r">S/ ${Number(k.ingresos).toFixed(2)}</td></tr>
        <tr><td><b>Venta adicional</b></td><td class="r">S/ ${Number(reporte.venta_adicional || 0).toFixed(2)}</td><td><b>Tareas</b></td><td class="r">${k.tareas_cumplidas}/${k.tareas_cumplidas + k.tareas_pendientes}</td></tr>
        ${reporte.citas ? `<tr><td><b>Citas</b></td><td class="r">${reporte.citas.total}</td><td><b>No vino</b></td><td class="r">${reporte.citas.no_vino}</td></tr>` : ''}
      </table>
      ${filaMed ? `<h4 style="margin:14px 0 4px;">Medicamentos más recetados vs stock</h4>
      <table style="width:100%;border-collapse:collapse;font-size:11.5px;"><tr style="background:#f4f7fa;"><th style="text-align:left;">Medicamento</th><th>Recetas</th><th>Unid.</th><th>Stock hoy</th></tr>${filaMed}</table>` : ''}
      ${filaDr ? `<h4 style="margin:14px 0 4px;">Por doctor</h4>
      <table style="width:100%;border-collapse:collapse;font-size:11.5px;"><tr style="background:#f4f7fa;"><th style="text-align:left;">Doctor</th><th>Consultas</th><th>Recetas</th><th>Disp.</th><th>Ingresos</th></tr>${filaDr}</table>` : ''}
      <style>td,th{padding:4px 6px;border-bottom:1px solid #eef2f7;}.r{text-align:right;}</style>
    </div>`;
    const w = window.open('', '_blank', 'width=760,height=860');
    if (!w) { toast?.('El navegador bloqueó la ventana de impresión.', 'warning'); return; }
    w.document.write(`<!doctype html><html><head><title>Reporte consultorio</title></head><body>${html}<script>setTimeout(() => window.print(), 350);</` + `script></body></html>`);
    w.document.close();
  };

  const verReceta = async (id, opts = {}) => {
    try {
      const r = await apiFetch(`/hc/recetas/${id}`);
      setRecetaVer(r);
      setRouteDetailLabel(`hc_recetas/${id}`, `Receta ${r?.receta?.codigo || '#' + id}`);
      if (!opts.desdeRuta && vistaMenu === 'recetas') irA('hc_recetas', { id });
    } catch (e) { toast?.(e.message, 'error'); }
  };
  const cerrarReceta = () => { setRecetaVer(null); if (vistaMenu === 'recetas' && rutaId) irA('hc_recetas', undefined, { replace: true }); };
  // URL → receta abierta / cerrada.
  useEffect(() => {
    if (vistaMenu !== 'recetas') return;
    if (/^\d+$/.test(String(rutaId || ''))) { if (Number(recetaVer?.receta?.id) !== Number(rutaId)) verReceta(Number(rutaId), { desdeRuta: true }); }
    else if (recetaVer) setRecetaVer(null);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [vistaMenu, rutaId]);

  const anularReceta = async (id) => {
    const seguro = await dialog.confirm({ title: '¿Anular receta?', text: 'Solo se puede si aún no fue dispensada.', danger: true });
    if (!seguro) return;
    try { await apiFetch(`/hc/recetas/${id}/anular`, { method: 'POST' }); toast?.('Receta anulada.', 'success'); setRecetaVer(null); cargarRecetas(); }
    catch (e) { toast?.(e.message, 'error'); }
  };

  // ── Enviar la receta al POS: carrito precargado + vínculo hc_receta_id ────
  const enviarAlPos = async (recetaId, codigo) => {
    try {
      const r = await apiFetch(`/hc/recetas/${recetaId}/para-pos`);
      const catalogo = await apiFetch('/products');
      const lista = Array.isArray(catalogo) ? catalogo : (catalogo?.items || catalogo?.data || []);
      const productos = [];
      let faltantes = 0;
      for (const it of (r?.items || [])) {
        if (!it.product_id) { faltantes++; continue; }
        const p = lista.find(x => Number(x.id) === Number(it.product_id));
        if (!p) { faltantes++; continue; }
        for (let n = 0; n < Math.max(1, Math.round(Number(it.cantidad) || 1)); n++) productos.push(p);
      }
      if (r?.servicio?.product_id) {
        const svc = lista.find(x => Number(x.id) === Number(r.servicio.product_id));
        if (svc) productos.push(svc);
      }
      if (!productos.length) { toast?.('Ningún ítem de la receta está en el catálogo vendible.', 'warning'); return; }
      // El POS toma este marcador al confirmar la venta (saleBody.hc_receta_id)
      // y el backend deja la receta como «dispensada».
      window.__hcRecetaPos = { id: recetaId, codigo: codigo || r?.receta?.codigo, paciente: r?.receta?.paciente || '' };
      window.dispatchEvent(new CustomEvent('eule:add-to-pos', { detail: { products: productos } }));
      if (typeof navigate === 'function') navigate('pos');
      toast?.(`Receta ${window.__hcRecetaPos.codigo} enviada al POS` + (faltantes ? ` · ${faltantes} ítem(s) fuera de stock omitido(s)` : ''), 'success');
    } catch (e) { toast?.(e.message, 'error'); }
  };

  // ── Imprimir receta (firma adjunta + CMP + QR) ────────────────────────────
  const imprimirReceta = (det) => {
    const x = det?.receta; if (!x) return;
    const esc = (v) => String(v ?? '').replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
    const items = (det.items || []).map((i, n) => `
      <div style="border:1px solid #dde4ec;border-radius:8px;padding:9px 12px;margin-top:7px;">
        <div style="font-weight:800;font-size:12.5px;">${n + 1}. ${esc(i.nombre)} × ${Number(i.cantidad)}</div>
        ${i.dosis ? `<div style="font-size:12px;color:#334155;">${esc(i.dosis)}</div>` : ''}
      </div>`).join('');
    const html = `
      <div style="font-family:Arial,sans-serif;color:#0f172a;max-width:520px;margin:0 auto;padding:10px;">
        <div style="display:flex;justify-content:space-between;border-bottom:3px solid #067a6f;padding-bottom:10px;">
          <div><div style="font-size:17px;font-weight:800;color:#067a6f;">RECETA MÉDICA</div>
            <div style="font-size:11px;color:#64748b;">${esc(x.codigo)} · ${new Date(x.created_at).toLocaleString('es-PE')}</div></div>
          ${x.valida_hasta ? `<div style="font-size:11px;color:#64748b;text-align:right;">Válida hasta<br><b>${new Date(x.valida_hasta + 'T12:00:00').toLocaleDateString('es-PE')}</b></div>` : ''}
        </div>
        <div style="font-size:12.5px;margin-top:10px;">
          <b>Paciente:</b> ${esc(x.paciente || '—')}${x.paciente_doc ? ` · <b>Doc:</b> ${esc(x.paciente_doc)}` : ''}
          ${det.dx?.cie10 ? ` · <b>Dx:</b> ${esc(det.dx.cie10)}` : ''}
        </div>
        <div style="font-size:15px;font-weight:800;color:#067a6f;margin-top:10px;">Rp/</div>
        ${items}
        ${x.indicaciones ? `<div style="font-size:12px;margin-top:9px;"><b>Indicaciones:</b> ${esc(x.indicaciones)}</div>` : ''}
        <div style="display:flex;justify-content:space-between;align-items:flex-end;margin-top:26px;">
          <div style="text-align:center;">
            ${x.firma_b64 ? `<img src="data:image/png;base64,${x.firma_b64}" style="max-width:170px;max-height:56px;object-fit:contain;" alt="firma">` : '<div style="height:44px;"></div>'}
            <div style="border-top:1px solid #334155;padding-top:4px;font-size:11.5px;">
              <b>${esc(x.doctor_nombre)}</b><br>CMP ${esc(x.cmp)}${x.especialidad ? ' · ' + esc(x.especialidad) : ''}
            </div>
          </div>
          ${det.qr_b64 ? `<div style="text-align:center;"><img src="data:image/png;base64,${det.qr_b64}" style="width:74px;height:74px;" alt="QR">
            <div style="font-size:9px;color:#64748b;">Verificar receta</div></div>` : ''}
        </div>
        <div style="border-top:1px dashed #dde4ec;margin-top:12px;padding-top:6px;font-size:9.5px;color:#94a3b8;text-align:center;">
          Receta emitida electrónicamente con firma adjunta del profesional.
        </div>
      </div>`;
    const w = window.open('', '_blank', 'width=640,height=800');
    if (!w) { toast?.('El navegador bloqueó la ventana de impresión.', 'warning'); return; }
    w.document.write(`<!doctype html><html><head><title>${esc(x.codigo)}</title></head><body>${html}<script>setTimeout(() => window.print(), 350);</` + `script></body></html>`);
    w.document.close();
  };

  const subirFirma = (e) => {
    const f = e.target.files?.[0]; e.target.value = '';
    if (!f) return;
    if (f.size > 300 * 1024) { toast?.('La firma debe pesar máximo 300 KB (recórtala o comprímela).', 'warning'); return; }
    const rd = new FileReader();
    rd.onload = () => {
      const b64 = String(rd.result || '').split(',')[1] || '';
      setPerfil(p => ({ ...p, firma_b64: b64 }));
    };
    rd.readAsDataURL(f);
  };

  const guardarPerfil = async () => {
    try {
      await apiFetch('/hc/perfil', { method: 'POST', body: JSON.stringify(perfil) });
      toast?.('Perfil médico guardado.', 'success');
      cargarEstado();
    } catch (e) { toast?.(e.message, 'error'); }
  };

  if (estado && !estado.activa) {
    return (
      <div className="panel" style={{ padding: 24 }}>
        <h2>🩺 Historia Clínica</h2>
        <p className="muted">Esta app del MicroHub no está instalada en esta empresa. Instálala desde el MicroHub para activar el consultorio.</p>
      </div>
    );
  }

  const rxTotal = rxItems.reduce((a, i) => a + Number(i.cantidad || 0) * Number(i.precio || 0), 0);
  const estadoCita = (cita) => (dia.consultas_cita || []).find(c => Number(c.cita_id) === Number(cita.id));

  return (
    <div className="hc-page">
      <style>{CSS_HC}</style>
      {dialogEl}

      <section className="panel" style={{ padding: 16, marginBottom: 12 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
          <div>
            <h2 style={{ margin: 0 }}>🩺 Historia clínica</h2>
            <p className="muted" style={{ margin: 0 }}>Cita → consulta → receta firmada → cobro en el POS.</p>
          </div>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            {vistaMenu && tab === 'consulta' && (
              <Button size="sm" onClick={() => { if (typeof navigate === 'function') volverDeConsulta(); else { setTab('dia'); cargarDia(); } }}>{vistaMenu === 'paciente' ? '← Volver a la ficha' : '← Volver a Mi día'}</Button>
            )}
            {! vistaMenu && [['dia', '📅 Mi día'], ['consulta', '🩺 Consulta'], ['recetas', '📝 Recetas'], ['reporte', '📈 Reporte'], ['perfil', '✍️ Mi perfil']].map(([id, lbl]) => (
              <Button key={id} size="sm" variant={tab === id ? 'primary' : undefined}
                onClick={() => { if (id === 'consulta' && !consultaId) { toast?.('Inicia una atención desde «Mi día».', 'info'); return; } setTab(id); }}>
                {lbl}
              </Button>
            ))}
          </div>
        </div>
        {estado && !estado.puede_recetar && (
          <div className="state-card warning" style={{ marginTop: 10 }}>
            <strong>Aún no puedes firmar recetas</strong>
            <p>Registra tu CMP y sube tu firma en <b>Mi perfil</b>. Las consultas sí puedes atenderlas.</p>
          </div>
        )}
      </section>

      {/* ── MI DÍA: izquierda las citas de hoy y consultas abiertas; derecha la
             agenda completa (calendario + reserva) del mismo módulo, filtrada al
             doctor. Así agenda y atiende sin cambiar de pantalla. ── */}
      {tab === 'dia' && (
        <div className="hc-dia-grid hc-anim">
        <section className="panel hc-dia-izq" style={{ padding: 16 }}>
          <h3 style={{ marginTop: 0 }}>Citas de hoy <span className="muted" style={{ fontWeight: 600, fontSize: 12 }}>· {new Date().toLocaleDateString('es-PE', { weekday: 'short', day: 'numeric', month: 'short' })}</span></h3>
          {!(dia.citas || []).length && (
            <div className="hc-vacio">
              <span aria-hidden="true">🗓️</span>
              <strong>Sin consultas para hoy</strong>
              <p className="muted">{(dia.sin_doctor || []).length ? 'Hay citas de hoy sin doctor asignado (abajo): asígnales doctor para atenderlas aquí.' : 'Agenda una desde el calendario de la derecha eligiendo el doctor.'}</p>
            </div>
          )}
          {(dia.sin_doctor || []).length > 0 && (
            <div className="hc-sin-doctor">
              <strong>Citas de hoy sin doctor ({dia.sin_doctor.length})</strong>
              <p className="muted">Se agendaron como servicio de mostrador. Con doctor pasan a «Citas de hoy» y se pueden atender.</p>
              {dia.sin_doctor.map((c) => (
                <div key={c.id} className="hc-card hc-sin-doctor-item">
                  <strong style={{ width: 52 }}>{c.hora}</strong>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <strong>{c.cliente_nombre}</strong>
                    <div className="muted" style={{ fontSize: 12 }}>{c.servicio_nombre}</div>
                  </div>
                  {esDoctor && !esAdminHc ? (
                    <Button size="sm" variant="primary" disabled={asignando === c.id} onClick={() => asignarDoctor(c, null)}>Tomar cita</Button>
                  ) : (
                    <select disabled={asignando === c.id || !doctores.length} defaultValue="" onChange={(e) => { if (e.target.value) asignarDoctor(c, Number(e.target.value)); }} aria-label="Asignar doctor">
                      <option value="">{doctores.length ? 'Asignar doctor…' : 'Sin doctores registrados'}</option>
                      {doctores.map((d) => <option key={d.user_id} value={d.user_id}>{d.name}</option>)}
                    </select>
                  )}
                </div>
              ))}
            </div>
          )}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {(dia.citas || []).map(c => {
              const ec = estadoCita(c);
              return (
                <div key={c.id} className="hc-card" style={{ display: 'flex', alignItems: 'center', gap: 12, border: '1px solid var(--line)', borderRadius: 12, padding: '10px 14px', background: 'var(--panel)' }}>
                  <strong style={{ width: 62, fontSize: 15 }}>{c.hora}</strong>
                  <div style={{ flex: 1 }}>
                    {c.customer_id && typeof navigate === 'function'
                      ? <button type="button" className="viz-link" onClick={() => navigate('historia_clinica', { id: c.customer_id })} title="Historia clínica del paciente"><strong>{c.cliente_nombre}</strong></button>
                      : <strong>{c.cliente_nombre}</strong>}
                    <div className="muted" style={{ fontSize: 12 }}>{c.servicio_nombre}{c.numero ? ` · ${c.numero}` : ''} · {c.estado}{dia.es_admin && c.doctor_nombre ? ` · ${c.doctor_nombre}` : ''}</div>
                  </div>
                  {ec?.estado === 'cerrada'
                    ? (
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        <span className="muted" style={{ fontWeight: 700 }}>✓ Atendida</span>
                        <Button size="sm" disabled={cargando} onClick={() => abrirConsulta({ consulta_id: ec.id, cita_id: c.id, customer_id: c.customer_id })}>Ver consulta →</Button>
                      </div>
                    )
                    : (
                      <Button size="sm" variant="primary" disabled={cargando}
                        onClick={() => abrirConsulta(ec ? { consulta_id: ec.id, cita_id: c.id, customer_id: c.customer_id } : { cita_id: c.id })}>
                        {ec ? 'Continuar consulta →' : 'Iniciar atención →'}
                      </Button>
                    )}
                </div>
              );
            })}
          </div>
          {(dia.abiertas || []).length > 0 && (
            <>
              <h3>Consultas abiertas</h3>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {dia.abiertas.map(c => (
                  <div key={c.id} className="hc-card" style={{ display: 'flex', alignItems: 'center', gap: 12, border: '1px solid var(--line)', borderRadius: 12, padding: '10px 14px', background: 'var(--panel)' }}>
                    <div style={{ flex: 1 }}>
                      <strong>{c.paciente || 'Paciente'}</strong>
                      <div className="muted" style={{ fontSize: 12 }}>{c.motivo || 'Consulta'} · {new Date(c.created_at).toLocaleString('es-PE')}</div>
                    </div>
                    <Button size="sm" onClick={() => abrirConsulta({ consulta_id: c.id, customer_id: c.customer_id })}>Abrir →</Button>
                  </div>
                ))}
              </div>
            </>
          )}
        </section>
        <section className="panel hc-dia-der" style={{ padding: 16 }}>
          <h3 style={{ marginTop: 0 }}>Mi agenda</h3>
          <AgendaServiciosView
            embedded
            doctorUserId={esDoctor && !esAdminHc ? currentUser?.id : null}
            initialVista="semana"
            currentUser={currentUser}
            toast={toast}
            onChange={cargarDia}
            routeParams={routeParams}
            navigate={navigate}
            routeView="hc_dia"
          />
        </section>
        </div>
      )}

      {/* ── FICHA DEL PACIENTE (historia_clinica/:customerId) ── */}
      {tab === 'paciente' && (
        <section className="panel hc-anim" style={{ padding: 16 }}>
          {!fichaPaciente && <p className="muted">Cargando la historia del paciente…</p>}
          {fichaPaciente?.error && <div className="state-card danger">{ficha.error}</div>}
          {fichaPaciente && !fichaPaciente.error && (() => {
            const h = fichaPaciente.historia || {};
            const consultas = fichaPaciente.consultas || [];
            const recetas = fichaPaciente.recetas || [];
            const doctorActivo = esDoctor || esAdminHc;
            return (
              <>
                <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
                  <div style={{ width: 44, height: 44, borderRadius: 999, background: 'var(--primary, #067a6f)', color: '#fff', display: 'flex', alignItems: 'center', justifyContent: 'center', fontWeight: 800 }}>
                    {(fichaPaciente.paciente?.customer_name || 'P').slice(0, 2).toUpperCase()}
                  </div>
                  <div style={{ flex: 1, minWidth: 200 }}>
                    <h3 style={{ margin: 0 }}>{fichaPaciente.paciente?.customer_name || 'Paciente'}</h3>
                    <div className="muted" style={{ fontSize: 12 }}>
                      {fichaPaciente.paciente?.customer_document ? `Doc ${fichaPaciente.paciente.customer_document} · ` : ''}{fichaPaciente.paciente?.phone ? `${fichaPaciente.paciente.phone} · ` : ''}{consultas.length} consulta(s) · {recetas.length} receta(s)
                    </div>
                  </div>
                  {h.alergias && <span style={{ fontSize: 10.5, fontWeight: 800, background: 'var(--danger-bg, rgba(220,38,38,.08))', color: '#b91c1c', border: '1px solid rgba(220,38,38,.35)', borderRadius: 999, padding: '4px 11px' }}>ALERGIAS: {String(h.alergias).toUpperCase().slice(0, 48)}</span>}
                  {doctorActivo && fichaPaciente.paciente?.id && (
                    <Button variant="primary" size="sm" disabled={cargando} onClick={() => abrirConsulta({ customer_id: fichaPaciente.paciente.id })}>Nueva consulta →</Button>
                  )}
                  <Button size="sm" onClick={imprimirHistoria} title="Imprime la historia clínica completa del paciente">🖨 Imprimir historia</Button>
                  {typeof navigate === 'function' && <Button size="sm" onClick={() => navigate('customers')}>Clientes</Button>}
                </div>

                <div className="hc-ficha-grid">
                  <section className="hc-card" style={{ border: '1px solid var(--line)', borderRadius: 12, padding: 14, background: 'var(--panel)' }}>
                    <h4 style={{ margin: '0 0 8px' }}>🧬 Antecedentes</h4>
                    <div style={{ fontSize: 12.5, display: 'grid', gap: 5 }}>
                      <div><b>Antecedentes:</b> {h.antecedentes || <span className="muted">—</span>}</div>
                      <div><b>Alergias:</b> {h.alergias || <span className="muted">ninguna registrada</span>}</div>
                      <div><b>Medicación actual:</b> {h.medicacion || <span className="muted">—</span>}</div>
                      {(() => { let aj = {}; try { aj = h.antecedentes_json ? JSON.parse(h.antecedentes_json) : {}; } catch {} return (
                        <>
                          {aj.quirurgicos && <div><b>Quirúrgicos:</b> {aj.quirurgicos}</div>}
                          {aj.familiares && <div><b>Familiares:</b> {aj.familiares}</div>}
                          {aj.habitos && <div><b>Hábitos:</b> {aj.habitos}</div>}
                          {(aj.sexo || aj.ocupacion || aj.estado_civil || aj.residencia) && <div className="muted" style={{ fontSize: 11.5 }}>{[aj.sexo === 'F' ? 'Femenino' : aj.sexo === 'M' ? 'Masculino' : '', aj.ocupacion, aj.estado_civil, aj.residencia].filter(Boolean).join(' · ')}</div>}
                        </>
                      ); })()}
                      {h.notas && <div style={{ background: 'var(--warning-bg)', border: '1px solid var(--warning-border)', borderRadius: 8, padding: '6px 9px' }}><b>📌 Nota:</b> {h.notas}</div>}
                    </div>
                  </section>
                  <section className="hc-card" style={{ border: '1px solid var(--line)', borderRadius: 12, padding: 14, background: 'var(--panel)' }}>
                    <h4 style={{ margin: '0 0 8px' }}>🩺 Consultas</h4>
                    {!consultas.length && <span className="muted" style={{ fontSize: 12 }}>Sin consultas registradas.</span>}
                    <div style={{ display: 'grid', gap: 6 }}>
                      {consultas.slice().sort((a, b) => new Date(b.created_at) - new Date(a.created_at)).map(c => (
                        <div key={c.id} className="hc-sin-doctor-item" style={{ margin: 0 }}>
                          <div style={{ flex: 1, minWidth: 0 }}>
                            <strong style={{ fontSize: 12.5 }}>{c.cie10 ? `${c.cie10} · ` : ''}{c.motivo || 'Consulta'}</strong>
                            <div className="muted" style={{ fontSize: 11 }}>{new Date(c.created_at).toLocaleString('es-PE')}{c.doctor_nombre ? ` · ${c.doctor_nombre}` : ''} · {c.estado === 'cerrada' ? 'cerrada' : 'abierta'}</div>
                          </div>
                          <Button size="sm" disabled={cargando} onClick={() => abrirConsulta({ consulta_id: c.id, customer_id: fichaPaciente.paciente?.id })}>{c.estado === 'cerrada' ? 'Ver' : 'Abrir'} →</Button>
                        </div>
                      ))}
                    </div>
                  </section>
                  <section className="hc-card" style={{ border: '1px solid var(--line)', borderRadius: 12, padding: 14, background: 'var(--panel)' }}>
                    <h4 style={{ margin: '0 0 8px' }}>📝 Recetas</h4>
                    {!recetas.length && <span className="muted" style={{ fontSize: 12 }}>Sin recetas emitidas.</span>}
                    <div style={{ display: 'grid', gap: 6 }}>
                      {recetas.slice().sort((a, b) => new Date(b.created_at) - new Date(a.created_at)).map(x => (
                        <div key={x.id} className="hc-sin-doctor-item" style={{ margin: 0 }}>
                          <div style={{ flex: 1, minWidth: 0 }}>
                            <strong style={{ fontSize: 12.5 }}>Receta {x.codigo || `#${x.id}`}</strong>
                            <div className="muted" style={{ fontSize: 11 }}>{new Date(x.created_at).toLocaleDateString('es-PE')}{x.doctor_nombre ? ` · ${x.doctor_nombre}` : ''} · {x.estado}</div>
                          </div>
                          <Button size="sm" onClick={() => verReceta(x.id)}>Ver</Button>
                        </div>
                      ))}
                    </div>
                  </section>
                  {(fichaPaciente.tareas || []).length > 0 && (
                    <section className="hc-card" style={{ border: '1px solid var(--line)', borderRadius: 12, padding: 14, background: 'var(--panel)' }}>
                      <h4 style={{ margin: '0 0 8px' }}>📋 Tareas</h4>
                      <div style={{ display: 'grid', gap: 4, fontSize: 12.5 }}>
                        {fichaPaciente.tareas.map(t => <div key={t.id}>{t.estado === 'cumplida' ? '✅' : '⏳'} {t.descripcion}</div>)}
                      </div>
                    </section>
                  )}
                </div>
              </>
            );
          })()}
        </section>
      )}

      {/* ── CONSULTA ── */}
      {tab === 'consulta' && hist && (
        <div className="hc-anim">
          <section className="panel" style={{ padding: '14px 16px', marginBottom: 12, background: '#0f172a', color: '#fff', borderRadius: 14 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
              <div style={{ width: 40, height: 40, borderRadius: 999, background: 'var(--primary, #067a6f)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontWeight: 800 }}>
                {(hist.paciente?.customer_name || 'P').slice(0, 2).toUpperCase()}
              </div>
              <div style={{ flex: 1 }}>
                <strong style={{ fontSize: 15 }}>{hist.paciente?.customer_name}</strong>
                <div style={{ fontSize: 12, color: '#94a3b8' }}>
                  {hist.paciente?.customer_document ? `Doc ${hist.paciente.customer_document} · ` : ''}Consulta #{consultaId}
                </div>
              </div>
              <Button size="sm" onClick={imprimirConsultaActual} title="Imprime esta consulta con formato de historia clínica (lo guardado)">🖨 Imprimir</Button>
              {consultaEstado === 'cerrada' && (
                <span title="La consulta ya se cerró. Puedes leerla y emitir la receta; para corregir la nota, reábrela."
                  style={{ fontSize: 10.5, fontWeight: 800, background: 'rgba(148,163,184,.18)', color: '#e2e8f0', border: '1px solid rgba(148,163,184,.45)', borderRadius: 999, padding: '4px 11px' }}>
                  ✓ CONSULTA CERRADA · SOLO LECTURA
                </span>
              )}
              {antecedentes.alergias && (
                <span style={{ fontSize: 10.5, fontWeight: 800, background: 'rgba(220,38,38,.2)', color: '#fca5a5', border: '1px solid rgba(220,38,38,.45)', borderRadius: 999, padding: '4px 11px' }}>
                  ALERGIAS: {antecedentes.alergias.toUpperCase().slice(0, 40)}
                </span>
              )}
            </div>
          </section>

          <section className="panel" style={{ padding: '12px 14px', marginBottom: 12 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11.5, fontWeight: 700 }}>
                Tipo de atención
                <select value={tipoAtencion} onChange={e => setTipoAtencion(e.target.value)} disabled={consultaEstado === 'cerrada'} style={{ width: 'auto', padding: '4px 26px 4px 8px', fontSize: 12 }}>
                  <option value="externa">Consulta externa</option>
                  <option value="emergencia">Emergencia</option>
                  <option value="hospitalizacion">Hospitalización</option>
                </select>
              </label>
              <b style={{ fontSize: 12 }}>Funciones vitales:</b>
              {[['pa', 'PA', '135/85'], ['fc', 'FC', '82'], ['fr', 'FR', '18'], ['temp', 'T °C', '36.8'], ['spo2', 'SpO₂', '97'], ['peso', 'Peso kg', '64'], ['talla', 'Talla m', '1.56']].map(([k, lbl, ph]) => (
                <label key={k} style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 11.5, color: 'var(--muted)' }}>
                  {lbl}
                  <input value={signos[k]} placeholder={ph} onChange={e => setSignos(x => ({ ...x, [k]: e.target.value }))}
                    style={{ width: 64, padding: '4px 6px' }} />
                </label>
              ))}
              {imc && (
                <span style={{ fontSize: 11.5, fontWeight: 800, color: 'var(--primary)' }} title="Índice de masa corporal (peso / talla²)">
                  IMC {imc}{Number(imc) >= 30 ? ' · obesidad' : Number(imc) >= 25 ? ' · sobrepeso' : Number(imc) < 18.5 ? ' · bajo peso' : ''}
                </span>
              )}
              <span style={{ marginLeft: 'auto', display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                {PLANTILLAS.map(t => (
                  <button key={t.n} onClick={() => aplicarPlantilla(t)}
                    style={{ fontSize: 11, fontWeight: 700, border: '1px solid var(--line)', background: 'var(--panel-2)', borderRadius: 999, padding: '4px 10px', cursor: 'pointer' }}>
                    {t.n}
                  </button>
                ))}
              </span>
            </div>
          </section>

          <div style={{ display: 'grid', gridTemplateColumns: 'minmax(260px, 330px) minmax(0, 1fr)', gap: 12 }}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <section className="panel" style={{ padding: 14 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <h3 style={{ margin: 0, fontSize: 13 }}>Antecedentes</h3>
                  <Button size="sm" onClick={() => (editAnt ? guardarAntecedentes() : setEditAnt(true))}>{editAnt ? 'Guardar' : 'Editar'}</Button>
                </div>
                {editAnt ? (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 8 }}>
                    <Field label="Antecedentes"><textarea rows={3} value={antecedentes.antecedentes} onChange={e => setAntecedentes(a => ({ ...a, antecedentes: e.target.value }))} /></Field>
                    <Field label="Alergias"><input value={antecedentes.alergias} onChange={e => setAntecedentes(a => ({ ...a, alergias: e.target.value }))} placeholder="penicilina, AINEs…" /></Field>
                    <Field label="Medicación actual"><textarea rows={2} value={antecedentes.medicacion} onChange={e => setAntecedentes(a => ({ ...a, medicacion: e.target.value }))} /></Field>
                    <Field label="Quirúrgicos y hospitalizaciones previas"><textarea rows={2} value={antJson.quirurgicos} onChange={e => setAntJson(a => ({ ...a, quirurgicos: e.target.value }))} placeholder="Apendicectomía 2019…" /></Field>
                    <Field label="Familiares"><textarea rows={2} value={antJson.familiares} onChange={e => setAntJson(a => ({ ...a, familiares: e.target.value }))} placeholder="Madre: diabetes tipo 2; padre: HTA…" /></Field>
                    <Field label="Fisiológicos y hábitos"><textarea rows={2} value={antJson.habitos} onChange={e => setAntJson(a => ({ ...a, habitos: e.target.value }))} placeholder="Tabaco, alcohol, actividad física, sueño, alimentación…" /></Field>
                    <Field label="Gineco-obstétricos / vacunas"><input value={antJson.ginecoobstetricos} onChange={e => setAntJson(a => ({ ...a, ginecoobstetricos: e.target.value }))} placeholder="G2 P2; vacunas al día…" /></Field>
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
                      <Field label="Ocupación"><input value={antJson.ocupacion} onChange={e => setAntJson(a => ({ ...a, ocupacion: e.target.value }))} /></Field>
                      <Field label="Estado civil"><input value={antJson.estado_civil} onChange={e => setAntJson(a => ({ ...a, estado_civil: e.target.value }))} /></Field>
                      <Field label="Sexo"><select value={antJson.sexo} onChange={e => setAntJson(a => ({ ...a, sexo: e.target.value }))}><option value="">—</option><option value="F">Femenino</option><option value="M">Masculino</option></select></Field>
                      <Field label="Residencia"><input value={antJson.residencia} onChange={e => setAntJson(a => ({ ...a, residencia: e.target.value }))} /></Field>
                    </div>
                    <Field label="Nota general del paciente (siempre visible)"><textarea rows={2} value={antecedentes.notas} onChange={e => setAntecedentes(a => ({ ...a, notas: e.target.value }))} placeholder="Ej: paciente ansiosa, prefiere jarabes; hija la acompaña…" /></Field>
                  </div>
                ) : (
                  <div style={{ fontSize: 12.5, marginTop: 8, display: 'flex', flexDirection: 'column', gap: 5 }}>
                    <div><b>Antecedentes:</b> {antecedentes.antecedentes || <span className="muted">—</span>}</div>
                    <div><b>Alergias:</b> {antecedentes.alergias || <span className="muted">ninguna registrada</span>}</div>
                    <div><b>Medicación:</b> {antecedentes.medicacion || <span className="muted">—</span>}</div>
                    {antJson.quirurgicos && <div><b>Quirúrgicos:</b> {antJson.quirurgicos}</div>}
                    {antJson.familiares && <div><b>Familiares:</b> {antJson.familiares}</div>}
                    {antJson.habitos && <div><b>Hábitos:</b> {antJson.habitos}</div>}
                    {antJson.ginecoobstetricos && <div><b>Gineco-obst. / vacunas:</b> {antJson.ginecoobstetricos}</div>}
                    {(antJson.ocupacion || antJson.estado_civil || antJson.sexo || antJson.residencia) && (
                      <div className="muted" style={{ fontSize: 11.5 }}>{[antJson.sexo === 'F' ? 'Femenino' : antJson.sexo === 'M' ? 'Masculino' : '', antJson.ocupacion, antJson.estado_civil, antJson.residencia].filter(Boolean).join(' · ')}</div>
                    )}
                    {antecedentes.notas && <div style={{ background: 'var(--warning-bg)', border: '1px solid var(--warning-border)', borderRadius: 8, padding: '6px 9px' }}><b>📌 Nota:</b> {antecedentes.notas}</div>}
                  </div>
                )}
              </section>
              <section className="panel" style={{ padding: 14 }}>
                <h3 style={{ margin: 0, fontSize: 13 }}>🕐 Línea de tiempo</h3>
                {(() => {
                  const eventos = [
                    ...(hist.consultas || []).map(c => ({ t: c.created_at, icon: '🩺', color: Number(c.id) === Number(consultaId) ? 'var(--primary)' : '#64748b', titulo: c.cie10 || c.motivo || 'Consulta', sub: `${c.doctor || ''} · ${c.estado}` })),
                    ...(hist.recetas || []).map(x => ({ t: x.created_at, icon: '📝', color: x.estado === 'dispensada' ? 'var(--success)' : x.estado === 'anulada' ? 'var(--danger)' : 'var(--info)', titulo: `Receta ${x.codigo}`, sub: `${x.doctor_nombre || ''} · ${x.estado}` })),
                    ...(hist.tareas || []).map(t => ({ t: t.cumplida_at || t.created_at, icon: t.estado === 'cumplida' ? '✅' : '⏳', color: t.estado === 'cumplida' ? 'var(--success)' : 'var(--warning)', titulo: t.descripcion, sub: t.estado === 'cumplida' ? 'Tarea cumplida' : 'Tarea pendiente' })),
                    ...(hist.adjuntos || []).map(a => ({ t: a.created_at, icon: '📎', color: 'var(--info)', titulo: a.nombre, sub: 'Archivo adjunto', click: () => abrirAdjunto(a) })),
                  ].filter(e => e.t).sort((a, b) => new Date(b.t) - new Date(a.t)).slice(0, 14);
                  if (!eventos.length) return <span className="muted" style={{ fontSize: 12 }}>Primera consulta del paciente.</span>;
                  return (
                    <div style={{ position: 'relative', marginTop: 10, paddingLeft: 18 }}>
                      <div style={{ position: 'absolute', left: 7, top: 4, bottom: 4, width: 2, background: 'var(--line)' }} />
                      {eventos.map((e, i) => (
                        <div key={i} onClick={e.click} style={{ position: 'relative', marginBottom: 11, cursor: e.click ? 'pointer' : 'default' }}>
                          <span style={{ position: 'absolute', left: -18, top: 1, width: 16, height: 16, borderRadius: 999, background: 'var(--panel)', border: `2px solid ${e.color}`, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 8 }}>{e.icon}</span>
                          <div style={{ fontSize: 12, fontWeight: 700, textDecoration: e.click ? 'underline' : 'none' }}>{e.titulo}</div>
                          <div className="muted" style={{ fontSize: 10.5 }}>{new Date(e.t).toLocaleDateString('es-PE')} · {e.sub}</div>
                        </div>
                      ))}
                    </div>
                  );
                })()}
              </section>

              <section className="panel" style={{ padding: 14 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <h3 style={{ margin: 0, fontSize: 13 }}>📋 Tareas del paciente</h3>
                  <span style={{ display: 'flex', gap: 6 }}>
                    {(hist.tareas || []).some(t => t.estado === 'pendiente') && (
                      <Button size="sm" onClick={recordarTareasWa} title="Envía al WhatsApp del paciente la lista de lo pendiente">📲 Recordar</Button>
                    )}
                    <Button size="sm" onClick={() => pedirAdjunto(0)} disabled={subiendo}>{subiendo ? 'Subiendo…' : '📎 Adjuntar'}</Button>
                  </span>
                </div>
                <div style={{ display: 'flex', gap: 6, marginTop: 8 }}>
                  <input value={nuevaTarea} onChange={e => setNuevaTarea(e.target.value)} placeholder="Sacarse hemograma, rayos X de tórax…"
                    onKeyDown={e => e.key === 'Enter' && crearTarea()} style={{ flex: 1 }} />
                  <Button size="sm" variant="primary" onClick={crearTarea}>＋</Button>
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 8 }}>
                  {(hist.tareas || []).map(t => (
                    <div key={t.id} style={{ display: 'flex', alignItems: 'center', gap: 8, background: 'var(--panel-2)', borderRadius: 8, padding: '6px 9px' }}>
                      <input type="checkbox" checked={t.estado === 'cumplida'} onChange={() => toggleTarea(t)} style={{ width: 15, height: 15, accentColor: 'var(--primary)' }} />
                      <span style={{ flex: 1, fontSize: 12, textDecoration: t.estado === 'cumplida' ? 'line-through' : 'none', color: t.estado === 'cumplida' ? 'var(--muted)' : 'inherit' }}>{t.descripcion}</span>
                      {t.estado !== 'cumplida' && (
                        <button onClick={() => pedirAdjunto(t.id)} title="Subir el resultado (lo marca cumplida)"
                          style={{ border: 0, background: 'transparent', cursor: 'pointer', fontSize: 13 }}>📎</button>
                      )}
                    </div>
                  ))}
                  {!(hist.tareas || []).length && <span className="muted" style={{ fontSize: 11.5 }}>Sin tareas. Deja aquí lo que el paciente debe traer (exámenes, placas…).</span>}
                </div>
                {(hist.adjuntos || []).length > 0 && (
                  <div style={{ marginTop: 8 }}>
                    <div className="muted" style={{ fontSize: 11, fontWeight: 700, marginBottom: 4 }}>ARCHIVOS ({hist.adjuntos.length})</div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                      {hist.adjuntos.slice(0, 8).map(a => (
                        <button key={a.id} onClick={() => abrirAdjunto(a)}
                          style={{ display: 'flex', gap: 6, alignItems: 'center', border: 0, background: 'transparent', cursor: 'pointer', font: 'inherit', fontSize: 11.5, color: 'var(--info)', padding: 0, textAlign: 'left' }}>
                          📎 <span style={{ textDecoration: 'underline', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{a.nombre}</span>
                          <span className="muted" style={{ marginLeft: 'auto', whiteSpace: 'nowrap' }}>{(a.tamano / 1024).toFixed(0)} KB</span>
                        </button>
                      ))}
                    </div>
                  </div>
                )}
                <input ref={adjuntoRef} type="file" accept="application/pdf,image/*" style={{ display: 'none' }} onChange={subirAdjunto} />
              </section>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              {/* ── 1. ANAMNESIS (NTS 139-MINSA) ── */}
              <section className="panel hc-minsa" style={{ padding: 16 }}>
                <h3 style={{ marginTop: 0, fontSize: 13 }}>1 · Anamnesis</h3>
                <div className="hc-filiacion muted">
                  <span><b>Paciente:</b> {hist.paciente?.customer_name || '—'}</span>
                  <span><b>DNI:</b> {hist.paciente?.customer_document || '—'}</span>
                  <span><b>Edad:</b> {edadDe(hist.paciente?.birth_date) || '—'}</span>
                  <span><b>Sexo:</b> {antJson.sexo === 'F' ? 'Femenino' : antJson.sexo === 'M' ? 'Masculino' : '—'}</span>
                  <span><b>Ocupación:</b> {antJson.ocupacion || '—'}</span>
                  <span><b>Estado civil:</b> {antJson.estado_civil || '—'}</span>
                  <span><b>Residencia:</b> {antJson.residencia || hist.paciente?.address || '—'}</span>
                  <span className="muted" style={{ fontSize: 11 }}>(filiación: se edita en Antecedentes)</span>
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: 8, marginTop: 8 }}>
                  <Field label="Motivo de consulta"><input value={nota.motivo} onChange={e => setNota(n => ({ ...n, motivo: e.target.value }))} placeholder="Dolor de garganta" /></Field>
                  <Field label="Tiempo de enfermedad"><input value={ficha.enfermedad_actual.tiempo} onChange={e => setFichaGrupo('enfermedad_actual', 'tiempo', e.target.value)} placeholder="2 días" /></Field>
                  <Field label="Forma de inicio">
                    <select value={ficha.enfermedad_actual.inicio} onChange={e => setFichaGrupo('enfermedad_actual', 'inicio', e.target.value)}><option value="">—</option><option value="brusco">Brusco</option><option value="insidioso">Insidioso</option></select>
                  </Field>
                  <Field label="Curso">
                    <select value={ficha.enfermedad_actual.curso} onChange={e => setFichaGrupo('enfermedad_actual', 'curso', e.target.value)}><option value="">—</option><option value="progresivo">Progresivo</option><option value="estacionario">Estacionario</option><option value="regresivo">Regresivo</option><option value="intermitente">Intermitente</option></select>
                  </Field>
                </div>
                <Field label="Enfermedad actual · relato cronológico y síntomas">
                  <textarea rows={3} value={ficha.enfermedad_actual.relato} onChange={e => setFichaGrupo('enfermedad_actual', 'relato', e.target.value)} placeholder="Refiere odinofagia de 2 días de evolución, fiebre no cuantificada, sin disnea…" />
                </Field>
              </section>

              {/* ── 2. EXAMEN FÍSICO ── */}
              <section className="panel hc-minsa" style={{ padding: 16 }}>
                <h3 style={{ marginTop: 0, fontSize: 13 }}>2 · Examen físico <span className="muted" style={{ fontWeight: 600, fontSize: 11.5 }}>· funciones vitales arriba</span></h3>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 8 }}>
                  <Field label="Estado general"><input value={ficha.examen_general.estado_general} onChange={e => setFichaGrupo('examen_general', 'estado_general', e.target.value)} placeholder="AREG, AREN, AREH" /></Field>
                  <Field label="Estado de conciencia"><input value={ficha.examen_general.conciencia} onChange={e => setFichaGrupo('examen_general', 'conciencia', e.target.value)} placeholder="LOTEP · Glasgow 15" /></Field>
                  <Field label="Piel y mucosas"><input value={ficha.examen_general.piel_mucosas} onChange={e => setFichaGrupo('examen_general', 'piel_mucosas', e.target.value)} placeholder="Tibia, hidratada, llenado capilar < 2 s" /></Field>
                </div>
                <details className="hc-sistemas" open={Object.values(ficha.examen_sistemas).some(Boolean)}>
                  <summary>Examen preferencial por sistemas</summary>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 8, marginTop: 8 }}>
                    {[['cabeza_cuello', 'Cabeza y cuello'], ['torax_pulmones', 'Tórax y pulmones'], ['cardiovascular', 'Cardiovascular'], ['abdomen', 'Abdomen'], ['genitourinario', 'Genitourinario'], ['extremidades', 'Extremidades / osteomuscular'], ['neurologico', 'Neurológico'], ['otros', 'Otros']].map(([k, l]) => (
                      <Field key={k} label={l}><textarea rows={1} value={ficha.examen_sistemas[k]} onChange={e => setFichaGrupo('examen_sistemas', k, e.target.value)} /></Field>
                    ))}
                  </div>
                </details>
              </section>

              {/* ── 3. ANÁLISIS Y PLAN DE TRABAJO ── */}
              <section className="panel hc-minsa" style={{ padding: 16 }}>
                <h3 style={{ marginTop: 0, fontSize: 13 }}>3 · Análisis y plan de trabajo</h3>
                <div className="hc-dx-head"><b style={{ fontSize: 12 }}>Diagnósticos (CIE-10)</b><Button size="sm" onClick={addDx}>＋ Diagnóstico</Button></div>
                {!ficha.diagnosticos.length && <p className="muted" style={{ margin: '4px 0 8px', fontSize: 12 }}>Sin diagnósticos aún. El CIE-10 principal también puede ir en la nota SOAP.</p>}
                <div style={{ display: 'grid', gap: 6 }}>
                  {ficha.diagnosticos.map((d, i) => (
                    <div key={i} className="hc-dx-row">
                      <input value={d.cie10} onChange={e => setDx(i, 'cie10', e.target.value)} placeholder="J03.9" style={{ width: 96 }} />
                      <input value={d.descripcion} onChange={e => setDx(i, 'descripcion', e.target.value)} placeholder="Amigdalitis aguda no especificada" />
                      <select value={d.tipo} onChange={e => setDx(i, 'tipo', e.target.value)} style={{ width: 'auto' }}><option value="presuntivo">Presuntivo</option><option value="definitivo">Definitivo</option><option value="descartado">Descartado</option></select>
                      <button type="button" className="remove-btn" onClick={() => delDx(i)} title="Quitar">✕</button>
                    </div>
                  ))}
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 8, marginTop: 10 }}>
                  <Field label="Exámenes auxiliares (laboratorio / imágenes)"><textarea rows={2} value={extras.examenes} onChange={e => setExtras(x => ({ ...x, examenes: e.target.value }))} placeholder="Hemograma, PCR, radiografía de tórax…" /></Field>
                  <Field label="Procedimientos solicitados"><textarea rows={2} value={ficha.plan.procedimientos} onChange={e => setFichaGrupo('plan', 'procedimientos', e.target.value)} placeholder="Nebulización, curación, inyectable…" /></Field>
                  <Field label="Tratamiento (dosis, vía, frecuencia, duración)"><textarea rows={2} value={ficha.plan.tratamiento} onChange={e => setFichaGrupo('plan', 'tratamiento', e.target.value)} placeholder="Amoxicilina 500 mg VO c/8 h × 7 días… (la receta firmada va abajo)" /></Field>
                  <Field label="Recomendaciones"><textarea rows={2} value={ficha.plan.recomendaciones} onChange={e => setFichaGrupo('plan', 'recomendaciones', e.target.value)} placeholder="Signos de alarma, control en 3 días…" /></Field>
                </div>
              </section>

              {/* ── 4. EMERGENCIA: triaje y estabilización ── */}
              {tipoAtencion === 'emergencia' && (
                <section className="panel hc-minsa" style={{ padding: 16, borderColor: '#dc2626' }}>
                  <h3 style={{ marginTop: 0, fontSize: 13 }}>4 · Emergencia · triaje y estabilización</h3>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 8 }}>
                    <Field label="Prioridad (triaje)">
                      <select value={ficha.emergencia.prioridad} onChange={e => setFichaGrupo('emergencia', 'prioridad', e.target.value)}><option value="">—</option><option value="I">I · Resucitación</option><option value="II">II · Emergencia</option><option value="III">III · Urgencia</option><option value="IV">IV · Urgencia menor</option><option value="V">V · Sin urgencia</option></select>
                    </Field>
                    <Field label="Hora de llegada"><input type="time" value={ficha.emergencia.hora_llegada} onChange={e => setFichaGrupo('emergencia', 'hora_llegada', e.target.value)} /></Field>
                    <Field label="Forma de llegada"><input value={ficha.emergencia.forma_llegada} onChange={e => setFichaGrupo('emergencia', 'forma_llegada', e.target.value)} placeholder="Por sus medios, ambulancia, familiar…" /></Field>
                  </div>
                  <Field label="Estabilización inmediata (medidas y respuesta)"><textarea rows={2} value={ficha.emergencia.estabilizacion} onChange={e => setFichaGrupo('emergencia', 'estabilizacion', e.target.value)} /></Field>
                  <Field label="Destino"><input value={ficha.emergencia.destino} onChange={e => setFichaGrupo('emergencia', 'destino', e.target.value)} placeholder="Alta, observación, referencia a IPRESS…" /></Field>
                </section>
              )}

              {/* ── 4. HOSPITALIZACIÓN: evolución diaria y epicrisis ── */}
              {tipoAtencion === 'hospitalizacion' && (
                <section className="panel hc-minsa" style={{ padding: 16 }}>
                  <h3 style={{ marginTop: 0, fontSize: 13 }}>4 · Hospitalización · evolución y epicrisis</h3>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 8 }}>
                    <Field label="Fecha de ingreso"><input type="date" value={ficha.hospitalizacion.fecha_ingreso} onChange={e => setFichaGrupo('hospitalizacion', 'fecha_ingreso', e.target.value)} /></Field>
                    <Field label="Servicio"><input value={ficha.hospitalizacion.servicio} onChange={e => setFichaGrupo('hospitalizacion', 'servicio', e.target.value)} /></Field>
                    <Field label="Cama"><input value={ficha.hospitalizacion.cama} onChange={e => setFichaGrupo('hospitalizacion', 'cama', e.target.value)} /></Field>
                  </div>
                  <b style={{ fontSize: 12, display: 'block', marginTop: 8 }}>Notas de evolución diaria</b>
                  <div style={{ display: 'grid', gap: 6, margin: '6px 0' }}>
                    {(ficha.evoluciones || []).map((ev, i) => (
                      <div key={i} className="hc-sin-doctor-item" style={{ margin: 0, alignItems: 'flex-start' }}>
                        <div style={{ flex: 1 }}><div className="muted" style={{ fontSize: 11 }}>{ev.fecha}{ev.autor ? ` · ${ev.autor}` : ''}</div><div style={{ fontSize: 12.5, whiteSpace: 'pre-wrap' }}>{ev.nota}</div></div>
                        {consultaEstado !== 'cerrada' && <button type="button" className="remove-btn" onClick={() => setFicha2(f => ({ ...f, evoluciones: f.evoluciones.filter((_, j) => j !== i) }))} title="Quitar">✕</button>}
                      </div>
                    ))}
                  </div>
                  <div style={{ display: 'flex', gap: 8, alignItems: 'flex-start' }}>
                    <textarea rows={2} value={nuevaEvolucion} onChange={e => setNuevaEvolucion(e.target.value)} placeholder="Evolución de hoy: S/O/A/P…" style={{ flex: 1 }} />
                    <Button size="sm" onClick={addEvolucion} disabled={!nuevaEvolucion.trim()}>Agregar</Button>
                  </div>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 8, marginTop: 8 }}>
                    <Field label="Fecha de alta"><input type="date" value={ficha.hospitalizacion.fecha_alta} onChange={e => setFichaGrupo('hospitalizacion', 'fecha_alta', e.target.value)} /></Field>
                    <Field label="Condición al alta"><input value={ficha.hospitalizacion.condicion_alta} onChange={e => setFichaGrupo('hospitalizacion', 'condicion_alta', e.target.value)} placeholder="Mejorado, curado, referido…" /></Field>
                  </div>
                  <Field label="Epicrisis (resumen de alta)"><textarea rows={3} value={ficha.hospitalizacion.epicrisis} onChange={e => setFichaGrupo('hospitalizacion', 'epicrisis', e.target.value)} /></Field>
                </section>
              )}

              <section className="panel" style={{ padding: 16 }}>
                <h3 style={{ marginTop: 0, fontSize: 13 }}>{tipoAtencion === 'externa' ? '4 · Evolución de hoy (SOAP)' : 'Nota SOAP de la atención'}</h3>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 8 }}>
                  <Field label="S · Subjetivo"><textarea rows={2} value={nota.soap_s} onChange={e => setNota(n => ({ ...n, soap_s: e.target.value }))} /></Field>
                  <Field label="O · Objetivo"><textarea rows={2} value={nota.soap_o} onChange={e => setNota(n => ({ ...n, soap_o: e.target.value }))} /></Field>
                  <Field label="A · Análisis / Dx"><textarea rows={2} value={nota.soap_a} onChange={e => setNota(n => ({ ...n, soap_a: e.target.value }))} /></Field>
                  <Field label="P · Plan"><textarea rows={2} value={nota.soap_p} onChange={e => setNota(n => ({ ...n, soap_p: e.target.value }))} /></Field>
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 8, marginTop: 6 }}>
                  <Field label="Indicaciones (no farmacológicas: dieta, reposo, cuidados)">
                    <textarea rows={2} value={extras.indicaciones} onChange={e => setExtras(x => ({ ...x, indicaciones: e.target.value }))} placeholder="Dieta blanda, abundantes líquidos, reposo relativo 2 días…" />
                  </Field>
                  <Field label="Observaciones de la atención">
                    <textarea rows={2} value={extras.observaciones} onChange={e => setExtras(x => ({ ...x, observaciones: e.target.value }))} placeholder="Paciente llegó con presión elevada; se recomendó control ambulatorio…" />
                  </Field>
                </div>
                <div style={{ display: 'flex', gap: 8, alignItems: 'flex-end', marginTop: 6, flexWrap: 'wrap' }}>
                  <Field label="Motivo / tiempo de enfermedad"><input style={{ width: 240 }} value={nota.motivo} onChange={e => setNota(n => ({ ...n, motivo: e.target.value }))} placeholder="Dolor de garganta · 2 días" /></Field>
                  <Field label="CIE-10"><input style={{ width: 110 }} value={nota.cie10} onChange={e => setNota(n => ({ ...n, cie10: e.target.value }))} placeholder="J03.9" /></Field>
                  <div style={{ marginLeft: 'auto', display: 'flex', gap: 8, alignItems: 'center' }}>
                    {consultaEstado === 'cerrada' ? (
                      <>
                        <span className="muted" style={{ fontSize: 12 }}>Cerrada · la receta se puede emitir abajo</span>
                        <Button onClick={reabrirConsulta}>Reabrir para editar</Button>
                      </>
                    ) : (
                      <>
                        <Button onClick={() => guardarConsulta(false)}>Guardar</Button>
                        <Button variant="primary" onClick={() => guardarConsulta(true)}>Cerrar consulta ✓</Button>
                      </>
                    )}
                  </div>
                </div>
              </section>

              <section className="panel" style={{ padding: 16, border: '2px solid var(--primary)' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
                  <h3 style={{ margin: 0, fontSize: 13 }}>Receta</h3>
                  <span className="muted" style={{ fontSize: 11 }}>Stock con la regla del POS (lotes + FEFO)</span>
                </div>
                <div style={{ position: 'relative', marginTop: 8 }}>
                  <input value={busca} onChange={e => setBusca(e.target.value)} placeholder="Buscar medicamento en tu stock…" style={{ width: '100%' }} />
                  {sugerencias.length > 0 && (
                    <div style={{ position: 'absolute', zIndex: 20, top: '100%', left: 0, right: 0, background: 'var(--panel)', border: '1px solid var(--line)', borderRadius: 10, boxShadow: '0 10px 24px rgba(15,23,42,.14)', overflow: 'hidden' }}>
                      {sugerencias.map(p => (
                        <div key={p.id} onClick={() => agregarRx(p)}
                          style={{ display: 'flex', justifyContent: 'space-between', gap: 10, padding: '8px 12px', cursor: p.bloqueado ? 'not-allowed' : 'pointer', opacity: p.bloqueado ? .6 : 1, borderBottom: '1px solid var(--panel-2)' }}>
                          <span><b>{p.name}</b>{p.generic_name ? <span className="muted"> · {p.generic_name}</span> : ''}{p.bloqueado ? ' ⛔' : ''}</span>
                          <span style={{ whiteSpace: 'nowrap', fontWeight: 700, color: Number(p.stock_pos) > 0 ? 'var(--success)' : 'var(--danger)' }}>
                            Stock {p.stock_pos} · {soles(p.price)}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 10 }}>
                  {rxItems.map((i, idx) => (
                    <div key={idx} style={{ display: 'flex', gap: 8, alignItems: 'center', background: 'var(--panel-2)', borderRadius: 9, padding: '8px 10px', flexWrap: 'wrap' }}>
                      <b style={{ flex: '1 1 160px' }}>{i.nombre}</b>
                      <input placeholder="Dosis: 1 tab c/8 h × 3 días" value={i.dosis} style={{ flex: '2 1 200px' }}
                        onChange={e => setRxItems(xs => xs.map((x, n) => n === idx ? { ...x, dosis: e.target.value } : x))} />
                      <input type="number" min="0.5" step="0.5" value={i.cantidad} style={{ width: 74 }}
                        onChange={e => setRxItems(xs => xs.map((x, n) => n === idx ? { ...x, cantidad: e.target.value } : x))} />
                      <span style={{ width: 78, textAlign: 'right', fontWeight: 700 }}>{soles(Number(i.cantidad || 0) * Number(i.precio || 0))}</span>
                      <button onClick={() => setRxItems(xs => xs.filter((_, n) => n !== idx))}
                        style={{ border: 0, background: 'transparent', color: 'var(--danger)', fontWeight: 800, cursor: 'pointer' }}>✕</button>
                    </div>
                  ))}
                  {!rxItems.length && <span className="muted" style={{ fontSize: 12 }}>Busca arriba y agrega los medicamentos de la receta.</span>}
                </div>
                <Field label="Indicaciones generales" style={{ marginTop: 8 }}>
                  <textarea rows={2} value={rxIndicaciones} onChange={e => setRxIndicaciones(e.target.value)} placeholder="Reposo, líquidos, control en 3 días…" />
                </Field>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 8, flexWrap: 'wrap', gap: 8 }}>
                  <span className="muted" style={{ fontSize: 12 }}>
                    {estado?.puede_recetar ? <>Se firmará con tu firma adjunta · <b>CMP {estado?.perfil?.cmp}</b></> : 'Completa tu perfil médico para poder firmar.'}
                    {rxItems.length > 0 && <> · Total {soles(rxTotal)}</>}
                  </span>
                  <Button variant="primary" onClick={emitirReceta} disabled={!rxItems.length}>Firmar y emitir receta →</Button>
                </div>
              </section>

              <section className="panel" style={{ padding: 16 }}>
                <h3 style={{ marginTop: 0, fontSize: 13 }}>Acciones de la consulta</h3>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 10 }}>
                  <div style={{ border: '1px solid var(--line)', borderRadius: 10, padding: 10 }}>
                    <b style={{ fontSize: 12 }}>🧪 Solicitar exámenes</b>
                    <textarea rows={2} value={extras.examenes} placeholder="Hemograma completo, glucosa en ayunas…"
                      onChange={e => setExtras(x => ({ ...x, examenes: e.target.value }))} style={{ width: '100%', marginTop: 6 }} />
                    <Button size="sm" onClick={imprimirExamenes} style={{ marginTop: 6 }}>🖨 Imprimir orden</Button>
                  </div>
                  <div style={{ border: '1px solid var(--line)', borderRadius: 10, padding: 10 }}>
                    <b style={{ fontSize: 12 }}>🛌 Descanso médico</b>
                    <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 6 }}>
                      <input type="number" min="1" max="30" value={extras.descanso_dias} placeholder="días"
                        onChange={e => setExtras(x => ({ ...x, descanso_dias: e.target.value }))} style={{ width: 80 }} />
                      <Button size="sm" onClick={imprimirDescanso}>🖨 Constancia</Button>
                    </div>
                    <div className="muted" style={{ fontSize: 11, marginTop: 4 }}>Sale firmada con tu CMP.</div>
                  </div>
                  <div style={{ border: '1px solid var(--primary-border)', background: 'var(--primary-bg)', borderRadius: 10, padding: 10 }}>
                    <b style={{ fontSize: 12, color: 'var(--primary)' }}>📅 Programar control</b>
                    <div className="muted" style={{ fontSize: 11, margin: '4px 0 6px' }}>Crea la cita en la agenda con recordatorio WhatsApp.</div>
                    <Button size="sm" variant="primary" onClick={programarControl}>Agendar control</Button>
                  </div>
                  <div style={{ border: '1px solid var(--line)', borderRadius: 10, padding: 10 }}>
                    <b style={{ fontSize: 12 }}>↗️ Referencia</b>
                    <input value={extras.referencia} placeholder="Derivar a cardiología / IPRESS…"
                      onChange={e => setExtras(x => ({ ...x, referencia: e.target.value }))} style={{ width: '100%', marginTop: 6 }} />
                    <div className="muted" style={{ fontSize: 11, marginTop: 4 }}>Se guarda en la consulta.</div>
                  </div>
                </div>
              </section>
            </div>
          </div>
        </div>
      )}

      {/* ── RECETAS ── */}
      {tab === 'recetas' && (
        <section className="panel hc-anim catalog-list-shell" style={{ padding: 0, overflow: 'hidden' }}>
          <div className="hc-rec-head">
            <div>
              <span className="eyebrow">Consultorio</span>
              <h2 style={{ margin: '2px 0 0', fontSize: 17 }}>Recetas emitidas</h2>
            </div>
            <div className="catalog-top-stats" style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              <span><b>{recetasMeta.total}</b> {fRec.estado ? fRec.estado + 's' : 'recetas'}</span>
            </div>
          </div>
          <div className="hc-rec-filtros">
            <input className="search-input" value={fRec.q} onChange={e => patchRec({ q: e.target.value })} placeholder="Buscar por código, paciente, DNI o doctor…" />
            <select value={fRec.estado} onChange={e => patchRec({ estado: e.target.value })} aria-label="Estado">
              <option value="">Todos los estados</option>
              <option value="emitida">Emitidas</option>
              <option value="dispensada">Dispensadas</option>
              <option value="anulada">Anuladas</option>
            </select>
            <input type="date" value={fRec.desde} onChange={e => patchRec({ desde: e.target.value })} aria-label="Desde" title="Desde" />
            <input type="date" value={fRec.hasta} onChange={e => patchRec({ hasta: e.target.value })} aria-label="Hasta" title="Hasta" />
            {esAdminHc && doctores.length > 0 && (
              <select value={fRec.doctor_user_id} onChange={e => patchRec({ doctor_user_id: e.target.value })} aria-label="Doctor">
                <option value="">Todos los doctores</option>
                {doctores.map(d => <option key={d.user_id} value={d.user_id}>{d.name}</option>)}
              </select>
            )}
            {(fRec.q || fRec.estado || fRec.desde || fRec.hasta || fRec.doctor_user_id) && (
              <Button size="sm" onClick={() => setFRec({ ...RECETAS_DEF })}>Limpiar</Button>
            )}
          </div>
          <div className="table-wrap">
            <table className="std-table hc-rec-tabla">
              <thead><tr><th>Código</th><th>Paciente</th><th>Doctor</th><th>Fecha</th><th className="r">Total</th><th>Estado</th><th></th></tr></thead>
              <tbody>
                {recetas.map(x => (
                  <tr key={x.id}>
                    <td><strong>{x.codigo}</strong><div className="muted" style={{ fontSize: 10.5 }}>{x.items} ítem(s)</div></td>
                    <td>
                      {x.customer_id && typeof navigate === 'function'
                        ? <button type="button" className="viz-link" onClick={() => navigate('historia_clinica', { id: x.customer_id })} title="Historia clínica del paciente">{x.paciente || '—'}</button>
                        : (x.paciente || '—')}
                      {x.paciente_doc && <div className="muted" style={{ fontSize: 10.5 }}>{x.paciente_doc}</div>}
                    </td>
                    <td>{x.doctor_nombre}<div className="muted" style={{ fontSize: 10.5 }}>CMP {x.cmp}</div></td>
                    <td style={{ whiteSpace: 'nowrap' }}>{new Date(x.created_at).toLocaleDateString('es-PE')}<div className="muted" style={{ fontSize: 10.5 }}>{new Date(x.created_at).toLocaleTimeString('es-PE', { hour: '2-digit', minute: '2-digit' })}</div></td>
                    <td className="r"><strong>{soles(x.total)}</strong></td>
                    <td>
                      <span className={`badge ${x.estado === 'dispensada' ? 'success' : x.estado === 'anulada' ? 'danger' : 'info'}`}>{x.estado}</span>
                    </td>
                    <td>
                      <div className="hc-rec-acciones">
                        <Button size="sm" onClick={() => verReceta(x.id)}>Ver</Button>
                        {x.estado === 'emitida' && <Button size="sm" onClick={() => avisarReceta(x.id)} title="Avisa por WhatsApp que su receta está lista">📲</Button>}
                        {x.estado === 'emitida' && <Button size="sm" variant="primary" onClick={() => enviarAlPos(x.id, x.codigo)}>🛒 POS</Button>}
                      </div>
                    </td>
                  </tr>
                ))}
                {!recetas.length && <tr><td className="empty" colSpan={7}>{recetasCargando ? 'Cargando…' : (fRec.q || fRec.estado || fRec.desde || fRec.hasta || fRec.doctor_user_id) ? 'Sin recetas con estos filtros.' : 'Aún no hay recetas.'}</td></tr>}
              </tbody>
            </table>
          </div>
          <div className="pagination-bar">
            <span>{recetasMeta.total ? `${(recetasMeta.page - 1) * recetasMeta.per_page + 1}–${Math.min(recetasMeta.page * recetasMeta.per_page, recetasMeta.total)} de ${recetasMeta.total}` : '0 resultados'}</span>
            <div className="pagination-buttons">
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, marginRight: 8, fontSize: 12, color: 'var(--muted)' }}>
                Filas
                <select value={fRec.per_page} onChange={e => patchRec({ per_page: e.target.value })}>
                  {['10', '20', '50', '100'].map(o => <option key={o} value={o}>{o}</option>)}
                </select>
              </label>
              <Button size="sm" onClick={() => patchRec({ page: '1' })} disabled={recetasMeta.page <= 1}>«</Button>
              <Button size="sm" onClick={() => patchRec({ page: String(Math.max(1, recetasMeta.page - 1)) })} disabled={recetasMeta.page <= 1}>‹</Button>
              <span className="page-indicator">{recetasMeta.page} / {recetasMeta.pages}</span>
              <Button size="sm" onClick={() => patchRec({ page: String(Math.min(recetasMeta.pages, recetasMeta.page + 1)) })} disabled={recetasMeta.page >= recetasMeta.pages}>›</Button>
              <Button size="sm" onClick={() => patchRec({ page: String(recetasMeta.pages) })} disabled={recetasMeta.page >= recetasMeta.pages}>»</Button>
            </div>
          </div>
        </section>
      )}

      {/* ── REPORTE ── */}
      {tab === 'reporte' && (
        <section className="panel hc-anim catalog-list-shell" style={{ padding: 0, overflow: 'hidden' }}>
          <div className="hc-rec-head">
            <div>
              <span className="eyebrow">Consultorio</span>
              <h2 style={{ margin: '2px 0 0', fontSize: 17 }}>{reporte?.solo_mias ? 'Mi producción' : 'Reporte del consultorio'}</h2>
            </div>
            <div className="cash-scope-bar" role="tablist" aria-label="Sección del reporte" style={{ margin: 0 }}>
              {[['registro', 'Registro'], ['graficos', 'Gráficos'], ['tablas', 'Tablas']].map(([k, l]) => (
                <button key={k} type="button" role="tab" aria-selected={subRep === k} className={`cash-scope-btn${subRep === k ? ' on' : ''}`} onClick={() => setSubRep(k)}>{l}</button>
              ))}
            </div>
          </div>
          <div className="hc-rec-filtros">
            {subRep === 'registro' && <input className="search-input" value={rango.q} onChange={e => patchRango({ q: e.target.value })} placeholder="Buscar paciente, DNI, motivo, CIE-10 o doctor…" />}
            <input type="date" value={rango.desde} onChange={e => patchRango({ desde: e.target.value })} aria-label="Desde" title="Desde" />
            <input type="date" value={rango.hasta} onChange={e => patchRango({ hasta: e.target.value })} aria-label="Hasta" title="Hasta" />
            {esAdminHc && doctores.length > 0 && (
              <select value={rango.doctor_user_id || ''} onChange={e => patchRango({ doctor_user_id: e.target.value })} aria-label="Doctor">
                <option value="">Todos los doctores</option>
                {doctores.map(d => <option key={d.user_id} value={d.user_id}>{d.name}</option>)}
              </select>
            )}
            {subRep === 'registro' ? (
              <>
                <select value={rango.tipo_atencion || ''} onChange={e => patchRango({ tipo_atencion: e.target.value })} aria-label="Tipo de atención">
                  <option value="">Todo tipo de atención</option><option value="externa">Consulta externa</option><option value="emergencia">Emergencia</option><option value="hospitalizacion">Hospitalización</option>
                </select>
                <select value={['abierta', 'cerrada'].includes(rango.estado) ? rango.estado : ''} onChange={e => patchRango({ estado: e.target.value })} aria-label="Estado de la consulta">
                  <option value="">Abiertas y cerradas</option><option value="abierta">Abiertas</option><option value="cerrada">Cerradas</option>
                </select>
              </>
            ) : (
              <select value={['abierta', 'cerrada'].includes(rango.estado) ? '' : (rango.estado || '')} onChange={e => patchRango({ estado: e.target.value })} aria-label="Estado de cita">
                <option value="">Todo estado de cita</option>
                {[['pendiente', 'Pendiente'], ['recordada', 'Recordada'], ['confirmada', 'Confirmada'], ['atendida', 'Atendida'], ['no_vino', 'No vino'], ['cancelada', 'Cancelada']].map(([v, l]) => <option key={v} value={v}>{l}</option>)}
              </select>
            )}
            {subRep !== 'registro' && <Button size="sm" variant="primary" onClick={() => cargarReporte()}>Actualizar</Button>}
            {subRep !== 'registro' && <Button size="sm" onClick={imprimirReporte} disabled={!reporte} title="Imprimir el reporte">🖨</Button>}
          </div>

          {/* ── REGISTRO: histórico de atenciones ── */}
          {subRep === 'registro' && (
            <>
              <div className="table-wrap">
                <table className="std-table hc-rec-tabla">
                  <thead><tr><th>Fecha</th><th>Paciente</th><th>Doctor</th><th>Motivo · Dx</th><th>Tipo</th><th>Cita</th><th>Receta</th><th>Estado</th><th></th></tr></thead>
                  <tbody>
                    {histRows.map(c => (
                      <tr key={c.id}>
                        <td style={{ whiteSpace: 'nowrap' }}>{new Date(c.created_at).toLocaleDateString('es-PE')}<div className="muted" style={{ fontSize: 10.5 }}>{new Date(c.created_at).toLocaleTimeString('es-PE', { hour: '2-digit', minute: '2-digit' })} · #{c.id}</div></td>
                        <td>
                          {c.customer_id && typeof navigate === 'function'
                            ? <button type="button" className="viz-link" onClick={() => navigate('historia_clinica', { id: c.customer_id })} title="Historia clínica del paciente">{c.paciente || '—'}</button>
                            : (c.paciente || '—')}
                          {c.paciente_doc && <div className="muted" style={{ fontSize: 10.5 }}>{c.paciente_doc}</div>}
                        </td>
                        <td>{c.doctor || '—'}</td>
                        <td>{c.motivo || <span className="muted">—</span>}{c.cie10 && <div className="muted" style={{ fontSize: 10.5 }}>CIE-10 {c.cie10}</div>}</td>
                        <td>{({ externa: 'Externa', emergencia: 'Emergencia', hospitalizacion: 'Hospitalización' })[c.tipo_atencion] || 'Externa'}</td>
                        <td>{c.cita_hora ? <>{c.cita_hora}<div className="muted" style={{ fontSize: 10.5 }}>{c.cita_estado}</div></> : <span className="muted">sin cita</span>}</td>
                        <td>{c.receta ? <>{c.receta.codigo}<div className="muted" style={{ fontSize: 10.5 }}>{c.receta.estado}{c.receta.n > 1 ? ` · ${c.receta.n} recetas` : ''}</div></> : <span className="muted">—</span>}</td>
                        <td><span className={`badge ${c.estado === 'cerrada' ? 'success' : 'warning'}`}>{c.estado}</span></td>
                        <td><div className="hc-rec-acciones"><Button size="sm" onClick={() => abrirConsulta({ consulta_id: c.id, customer_id: c.customer_id, cita_id: c.cita_id })}>{c.estado === 'cerrada' ? 'Ver' : 'Abrir'}</Button></div></td>
                      </tr>
                    ))}
                    {!histRows.length && <tr><td className="empty" colSpan={9}>{histCargando ? 'Cargando…' : 'Sin atenciones con estos filtros.'}</td></tr>}
                  </tbody>
                </table>
              </div>
              <div className="pagination-bar">
                <span>{histMeta.total ? `${(histMeta.page - 1) * histMeta.per_page + 1}–${Math.min(histMeta.page * histMeta.per_page, histMeta.total)} de ${histMeta.total}` : '0 resultados'}</span>
                <div className="pagination-buttons">
                  <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, marginRight: 8, fontSize: 12, color: 'var(--muted)' }}>
                    Filas
                    <select value={rango.per_page} onChange={e => patchRango({ per_page: e.target.value })}>{['10', '20', '50', '100'].map(o => <option key={o} value={o}>{o}</option>)}</select>
                  </label>
                  <Button size="sm" onClick={() => patchRango({ page: '1' })} disabled={histMeta.page <= 1}>«</Button>
                  <Button size="sm" onClick={() => patchRango({ page: String(Math.max(1, histMeta.page - 1)) })} disabled={histMeta.page <= 1}>‹</Button>
                  <span className="page-indicator">{histMeta.page} / {histMeta.pages}</span>
                  <Button size="sm" onClick={() => patchRango({ page: String(Math.min(histMeta.pages, histMeta.page + 1)) })} disabled={histMeta.page >= histMeta.pages}>›</Button>
                  <Button size="sm" onClick={() => patchRango({ page: String(histMeta.pages) })} disabled={histMeta.page >= histMeta.pages}>»</Button>
                </div>
              </div>
            </>
          )}

          {subRep !== 'registro' && reporte && (
            <div className="hc-rep-body">
              {subRep === 'graficos' && (<>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 10, marginTop: 14 }}>
                {[
                  ['Consultas', reporte.kpis.consultas, `${reporte.kpis.cerradas} cerradas`],
                  ['Pacientes', reporte.kpis.pacientes, 'únicos del período'],
                  ['Recetas', reporte.kpis.recetas, `${reporte.kpis.dispensadas} dispensadas`],
                  ['Ingresos', soles(reporte.kpis.ingresos), 'ventas de recetas'],
                  ['Tareas', `${reporte.kpis.tareas_cumplidas}/${reporte.kpis.tareas_cumplidas + reporte.kpis.tareas_pendientes}`, 'cumplidas / total'],
                  ['Venta adicional', soles(reporte.venta_adicional || 0), 'extra que llevó el POS'],
                  ...(reporte.conversion ? [['Conversión Rp', reporte.conversion.tasa != null ? `${reporte.conversion.tasa}%` : '—', reporte.conversion.horas_promedio != null ? `dispensa en ~${reporte.conversion.horas_promedio} h` : `${reporte.conversion.pendientes} sin cobrar`]] : []),
                  ...(reporte.citas ? [['Asistencia', reporte.citas.total ? `${Math.round((reporte.citas.atendidas) * 100 / reporte.citas.total)}%` : '—', `${reporte.citas.no_vino} no vino · ${reporte.citas.canceladas} canceladas`]] : []),
                ].map(([t, v, d]) => (
                  <div key={t} className="hc-card" style={{ border: '1px solid var(--line)', borderRadius: 12, padding: '12px 14px', background: 'var(--panel)' }}>
                    <div className="muted" style={{ fontSize: 10.5, fontWeight: 800, textTransform: 'uppercase' }}>{t}</div>
                    <div style={{ fontSize: 21, fontWeight: 800 }}>{v}</div>
                    <div className="muted" style={{ fontSize: 11 }}>{d}</div>
                  </div>
                ))}
              </div>

              {/* Los tres gráficos en una fila (3 columnas); en pantallas angostas se apilan. */}
              <div className="hc-graficos-grid">
              {/* Columnas por día: citas agendadas vs atendidas (y consultas cerradas). */}
              {(reporte.serie || []).length > 0 && (
                <div className="hc-card" style={{ marginTop: 14, border: '1px solid var(--line)', borderRadius: 12, padding: '12px 14px', background: 'var(--panel)' }}>
                  <BarChart
                    title="Atenciones por día"
                    data={reporte.serie.map(d => ({ label: d.fecha.slice(8, 10) + '/' + d.fecha.slice(5, 7), citas: d.citas || 0, atendidas: d.atendidas || 0, consultas: d.consultas || 0 }))}
                    series={[{ key: 'citas', label: 'Citas agendadas' }, { key: 'atendidas', label: 'Atendidas' }, { key: 'consultas', label: 'Consultas registradas' }]}
                    colors={['var(--viz-1)', 'var(--viz-3)', 'var(--viz-2)']}
                    height={230}
                  />
                </div>
              )}

              {/* Comparativo entre doctores. */}
              {!reporte.solo_mias && (reporte.por_doctor || []).length > 0 && (
                <div className="hc-card" style={{ marginTop: 14, border: '1px solid var(--line)', borderRadius: 12, padding: '12px 14px', background: 'var(--panel)' }}>
                  <BarChart
                    title="Comparativo por doctor"
                    horizontal
                    data={reporte.por_doctor.map(d => ({ label: d.doctor || `Doctor #${d.doctor_user_id}`, citas: d.citas || 0, atendidas: d.atendidas || 0, consultas: d.consultas || 0 }))}
                    series={[{ key: 'citas', label: 'Citas agendadas' }, { key: 'atendidas', label: 'Atendidas' }, { key: 'consultas', label: 'Consultas registradas' }]}
                    colors={['var(--viz-1)', 'var(--viz-3)', 'var(--viz-2)']}
                  />
                </div>
              )}

              {/* Línea de tiempo del período: consultas vs recetas por día */}
              {(reporte.serie || []).some(d => d.consultas || d.recetas) && (() => {
                const serie = reporte.serie;
                const W = 720, H = 160, PAD = 26;
                const max = Math.max(1, ...serie.map(d => Math.max(d.consultas, d.recetas)));
                const x = i => PAD + (serie.length === 1 ? (W - 2 * PAD) / 2 : i * (W - 2 * PAD) / (serie.length - 1));
                const y = v => H - PAD - v * (H - 2 * PAD) / max;
                const linea = k => serie.map((d, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(d[k]).toFixed(1)}`).join(' ');
                return (
                  <div className="hc-card" style={{ border: '1px solid var(--line)', borderRadius: 12, padding: '12px 14px', background: 'var(--panel)', minWidth: 0 }}>
                    <div style={{ display: 'flex', gap: 14, fontSize: 11.5, fontWeight: 700, marginBottom: 4, flexWrap: 'wrap' }}>
                      <strong style={{ fontSize: 12.5, marginRight: 4 }}>Consultas y recetas por día</strong>
                      <span style={{ color: 'var(--primary)' }}>● Consultas</span>
                      <span style={{ color: 'var(--info)' }}>● Recetas</span>
                    </div>
                    <svg viewBox={`0 0 ${W} ${H}`} width={W} height={H} style={{ maxWidth: '100%', height: 'auto', background: 'var(--panel-2)', borderRadius: 10 }}>
                      {[0, 0.5, 1].map(f => (
                        <g key={f}>
                          <line x1={PAD} x2={W - PAD} y1={y(max * f)} y2={y(max * f)} stroke="var(--line)" strokeDasharray="3 3" />
                          <text x={6} y={y(max * f) + 3} fontSize="9" fill="var(--muted)">{Math.round(max * f)}</text>
                        </g>
                      ))}
                      <path d={linea('consultas')} fill="none" stroke="var(--primary)" strokeWidth="2.2" strokeLinecap="round" />
                      <path d={linea('recetas')} fill="none" stroke="var(--info)" strokeWidth="2" strokeLinecap="round" strokeDasharray="1 0" opacity="0.85" />
                      {serie.map((d, i) => (
                        <g key={d.fecha}>
                          <circle cx={x(i)} cy={y(d.consultas)} r="3" fill="var(--primary)"><title>{d.fecha}: {d.consultas} consultas</title></circle>
                          <circle cx={x(i)} cy={y(d.recetas)} r="2.6" fill="var(--info)"><title>{d.fecha}: {d.recetas} recetas</title></circle>
                          {(serie.length <= 16 || i % Math.ceil(serie.length / 12) === 0) && (
                            <text x={x(i)} y={H - 8} fontSize="8.5" fill="var(--muted)" textAnchor="middle">{d.fecha.slice(5)}</text>
                          )}
                        </g>
                      ))}
                    </svg>
                  </div>
                );
              })()}
              </div>

              </>)}

              {subRep === 'tablas' && (<>
              {(reporte.serie || []).length > 0 && (
                <div className="fc-tbl-wrap">
                  <h4 style={{ margin: '0 0 6px' }}>Atenciones por día</h4>
                  <table className="std-table hc-rec-tabla">
                    <thead><tr><th>Día</th><th className="r">Citas</th><th className="r">Atendidas</th><th className="r">No vino</th><th className="r">Canceladas</th><th className="r">Consultas</th><th className="r">Recetas</th></tr></thead>
                    <tbody>
                      {reporte.serie.filter(d => d.citas || d.consultas || d.recetas || d.no_vino || d.canceladas).map(d => (
                        <tr key={d.fecha}><td>{d.fecha.slice(8, 10)}/{d.fecha.slice(5, 7)}/{d.fecha.slice(0, 4)}</td><td className="r">{d.citas || 0}</td><td className="r">{d.atendidas || 0}</td><td className="r">{d.no_vino || 0}</td><td className="r">{d.canceladas || 0}</td><td className="r">{d.consultas || 0}</td><td className="r">{d.recetas || 0}</td></tr>
                      ))}
                      {!reporte.serie.some(d => d.citas || d.consultas || d.recetas) && <tr><td className="empty" colSpan={7}>Sin actividad en el período.</td></tr>}
                    </tbody>
                  </table>
                </div>
              )}
              {(reporte.farmacia?.top_medicamentos || []).length > 0 && (
                <div style={{ marginTop: 14 }}>
                  <h4 style={{ margin: '0 0 6px' }}>💊 Farmacia ↔ Consultorio · lo más recetado vs tu stock de hoy</h4>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                    {reporte.farmacia.top_medicamentos.map((m, i) => (
                      <div key={i} style={{ display: 'flex', gap: 10, alignItems: 'center', border: `1px solid ${m.por_quebrar ? 'var(--warning-border)' : 'var(--line)'}`, background: m.por_quebrar ? 'var(--warning-bg)' : 'var(--panel)', borderRadius: 10, padding: '7px 12px', fontSize: 12.5, flexWrap: 'wrap' }}>
                        <b style={{ flex: 1, minWidth: 160 }}>{m.nombre}</b>
                        <span className="muted">{m.recetas} receta(s) · {Number(m.unidades)} unid. recetadas</span>
                        <span style={{ fontWeight: 800, color: (m.stock_actual ?? 0) <= 0 ? 'var(--danger)' : m.por_quebrar ? 'var(--warning)' : 'var(--success)' }}>
                          Stock hoy: {m.stock_actual ?? 'no está en catálogo'}
                        </span>
                        {m.por_quebrar && <span style={{ fontSize: 10, fontWeight: 800, background: 'var(--warning)', color: '#fff', borderRadius: 999, padding: '2px 9px' }}>POR QUEBRAR — compra antes de que falte</span>}
                      </div>
                    ))}
                  </div>
                  {(reporte.farmacia.sin_stock || []).length > 0 && (
                    <div className="state-card danger" style={{ marginTop: 8 }}>
                      <strong>Recetado que HOY no puedes vender</strong>
                      <p style={{ margin: 0 }}>{reporte.farmacia.sin_stock.map(m => m.nombre).join(' · ')} — súmalo a la próxima compra o define su equivalente.</p>
                    </div>
                  )}
                </div>
              )}

              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: 14, marginTop: 14 }}>
                {!reporte.solo_mias && (reporte.por_doctor || []).length > 0 && (
                  <div>
                    <h4 style={{ margin: '0 0 6px' }}>Por doctor</h4>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                      {reporte.por_doctor.map(d => (
                        <div key={d.doctor_user_id} style={{ display: 'flex', gap: 10, alignItems: 'center', border: '1px solid var(--line)', borderRadius: 10, padding: '8px 12px', fontSize: 12.5 }}>
                          <b style={{ flex: 1 }}>{d.doctor || 'Doctor'}</b>
                          <span>{d.consultas} consultas</span>
                          <span>{d.recetas} recetas ({d.dispensadas} disp.)</span>
                          <b>{soles(d.ingresos)}</b>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
                {(reporte.top_dx || []).length > 0 && (
                  <div>
                    <h4 style={{ margin: '0 0 6px' }}>Diagnósticos frecuentes</h4>
                    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                      {reporte.top_dx.map(d => (
                        <span key={d.cie10} style={{ fontSize: 11.5, fontWeight: 700, border: '1px solid var(--line)', borderRadius: 999, padding: '4px 11px' }}>
                          {d.cie10} · {d.n}
                        </span>
                      ))}
                    </div>
                  </div>
                )}
              </div>
              </>)}
              {!(reporte.serie || []).length && <p className="muted" style={{ marginTop: 14 }}>Sin actividad en el período elegido.</p>}
            </div>
          )}
          {subRep !== 'registro' && !reporte && <p className="muted" style={{ padding: 16 }}>Cargando el reporte…</p>}
        </section>
      )}

      {/* ── PERFIL ── */}
      {tab === 'perfil' && (
        <section className="panel hc-anim" style={{ padding: 16, maxWidth: 560 }}>
          <h3 style={{ marginTop: 0 }}>Mi perfil médico</h3>
          <p className="muted" style={{ marginTop: 0 }}>El CMP y la firma se estampan en cada receta que emitas (quedan congelados en la receta emitida).</p>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <Field label="CMP (colegiatura)"><input value={perfil.cmp} onChange={e => setPerfil(p => ({ ...p, cmp: e.target.value }))} placeholder="067452" /></Field>
            <Field label="Especialidad"><input value={perfil.especialidad} onChange={e => setPerfil(p => ({ ...p, especialidad: e.target.value }))} placeholder="Medicina General" /></Field>
            <Field label="Firma adjunta (PNG, fondo transparente, máx 300 KB)">
              <input type="file" accept="image/png,image/jpeg" onChange={subirFirma} />
            </Field>
            {perfil.firma_b64 && (
              <div style={{ border: '1px dashed var(--line)', borderRadius: 10, padding: 10, textAlign: 'center', background: '#fff' }}>
                <img src={`data:image/png;base64,${perfil.firma_b64}`} alt="firma" style={{ maxWidth: 220, maxHeight: 70, objectFit: 'contain' }} />
              </div>
            )}
            <div><Button variant="primary" onClick={guardarPerfil}>Guardar perfil</Button></div>
          </div>
        </section>
      )}

      {/* ── DETALLE DE RECETA ── */}
      <Modal open={!!recetaVer} title={`Receta ${recetaVer?.receta?.codigo || ''}`} onClose={cerrarReceta}>
        {recetaVer && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div style={{ fontSize: 13 }}>
              <b>{recetaVer.receta.paciente || 'Paciente'}</b> · {recetaVer.receta.doctor_nombre} (CMP {recetaVer.receta.cmp})
              <div className="muted" style={{ fontSize: 12 }}>Estado: <b>{recetaVer.receta.estado}</b> · {new Date(recetaVer.receta.created_at).toLocaleString('es-PE')}</div>
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
              {(recetaVer.items || []).map((i, n) => (
                <div key={n} style={{ display: 'flex', justifyContent: 'space-between', gap: 10, background: 'var(--panel-2)', borderRadius: 8, padding: '7px 10px', fontSize: 12.5 }}>
                  <span><b>{i.nombre}</b>{i.dosis ? <span className="muted"> · {i.dosis}</span> : ''}</span>
                  <span style={{ whiteSpace: 'nowrap' }}>× {Number(i.cantidad)} · {soles(Number(i.cantidad) * Number(i.precio))}</span>
                </div>
              ))}
            </div>
            {recetaVer.receta.firma_b64 && (
              <div style={{ textAlign: 'center' }}>
                <img src={`data:image/png;base64,${recetaVer.receta.firma_b64}`} alt="firma" style={{ maxWidth: 180, maxHeight: 56, objectFit: 'contain' }} />
                <div className="muted" style={{ fontSize: 11 }}>{recetaVer.receta.doctor_nombre} · CMP {recetaVer.receta.cmp}</div>
              </div>
            )}
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
              {recetaVer.link_publico && <Button size="sm" onClick={() => { navigator.clipboard?.writeText(recetaVer.link_publico); toast?.('Link de verificación copiado.', 'success'); }}>Copiar link</Button>}
              <Button size="sm" onClick={() => imprimirReceta(recetaVer)}>🖨 Imprimir</Button>
              {recetaVer.receta.estado === 'emitida' && (
                <>
                  <Button size="sm" onClick={() => avisarReceta(recetaVer.receta.id)}>📲 WhatsApp</Button>
                  <Button size="sm" onClick={() => anularReceta(recetaVer.receta.id)}>Anular</Button>
                  <Button size="sm" variant="primary" onClick={() => { setRecetaVer(null); enviarAlPos(recetaVer.receta.id, recetaVer.receta.codigo); }}>🛒 Enviar al POS</Button>
                </>
              )}
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
