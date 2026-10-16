// Bandeja de incidencias de INNOMAX (servicio técnico en campo).
//
// El ticket aquí no es una venta: es una avería en la sede de un cliente, y lo
// que decide la jornada del técnico es "qué está abierto y desde cuándo". Por
// eso el filtrado se hace SIEMPRE contra la API (/innomax/tickets acepta
// estado, sede, sistema y rango) y nunca sobre la página ya descargada: con 128
// tickets y paginación de 25, filtrar en el cliente escondería los que están en
// la página 4 y el usuario juraría que no existen.
//
// El color de estado nunca va solo. La convención de marca (pendiente ámbar,
// evaluación azul, proceso morado, resuelta verde) sirve para barrer la tabla
// de un vistazo, pero cada chip lleva su texto: en un monitor de vigilancia con
// el brillo bajo, o para un daltónico, ámbar y verde son el mismo gris.

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useInnomaxPase, PaseRibbon } from './innomaxPase.jsx';
import {
  apiFetch, asArray, Button, Drawer, Field, fetchApiBlob, fmtDate, intFmt, Kpi, Modal, useDialog, useToast,
} from '../core/shared.jsx';

// Marca INNOMAX. Se declaran como constantes y no sueltas en el JSX porque el
// azul marino se repite en cabeceras, líneas de tiempo y foco de pestañas.
const AZUL = '#0d2340';
const VERDE = '#00a651';

// Los cuatro estados del backend (InnomaxController::ESTADOS), en el orden real
// del flujo de campo. Mandar cualquier otro string devuelve 422, así que esta
// lista es la única fuente de los botones y del filtro.
const ESTADOS = [
  { id: 'pendiente', label: 'Pendiente', color: '#e0a109', icon: '🕐' },
  { id: 'evaluacion', label: 'Evaluación', color: '#2b7fd4', icon: '🔎' },
  { id: 'proceso', label: 'En proceso', color: '#6d34b8', icon: '🔧' },
  { id: 'resuelta', label: 'Resuelta', color: VERDE, icon: '✅' },
];
const ESTADO_POR_ID = Object.fromEntries(ESTADOS.map((e) => [e.id, e]));
const infoEstado = (id) => ESTADO_POR_ID[id] || { id, label: id || '—', color: 'var(--muted)', icon: '•' };

// Estado terminal (InnomaxController::ESTADO_CERRADO). Se nombra en vez de
// repetir el literal 'resuelta' en media docena de condiciones: es lo que
// decide qué botones se ven y si el ticket se cierra o se reabre.
const ESTADO_CERRADO = 'resuelta';

// Mínimos que ya valida el backend (InnomaxTicketController). Se repiten aquí
// para avisar junto al campo antes de mandar; el servidor sigue siendo quien
// manda, esto solo evita el viaje y el 422 anónimo.
const MIN_SOLUCION = 10;
const MIN_NOTA = 3;

const PRIORIDADES = {
  alta: { label: 'Alta', color: '#c0392b' },
  media: { label: 'Media', color: '#b45309' },
  baja: { label: 'Baja', color: '#4b5563' },
};

// Chip de estado: punto de color + etiqueta. El fondo se calcula con color-mix
// sobre el propio color para que el tinte funcione igual en tema claro y
// oscuro, sin mantener dos paletas.
function EstadoChip({ estado, size = 'md' }) {
  const e = infoEstado(estado);
  const chico = size === 'sm';
  return (
    <span
      style={{
        display: 'inline-flex', alignItems: 'center', gap: 6, whiteSpace: 'nowrap',
        padding: chico ? '2px 8px' : '3px 10px', borderRadius: 999,
        fontSize: chico ? 11.5 : 12.5, fontWeight: 700, lineHeight: 1.6,
        color: e.color,
        background: `color-mix(in srgb, ${e.color} 14%, transparent)`,
        border: `1px solid color-mix(in srgb, ${e.color} 40%, transparent)`,
      }}
    >
      <i aria-hidden="true" style={{ width: 7, height: 7, borderRadius: '50%', background: e.color, flex: 'none' }} />
      {e.label}
    </span>
  );
}

function PrioridadChip({ prioridad }) {
  const p = PRIORIDADES[String(prioridad || '').toLowerCase()];
  if (!p) return <span className="muted" style={{ fontSize: 12 }}>{prioridad || '—'}</span>;
  return (
    <span style={{ fontSize: 12, fontWeight: 700, color: p.color, whiteSpace: 'nowrap' }}>
      {p.label}
    </span>
  );
}

// Estado vacío / de error con la misma caja punteada del resto del sistema:
// decir qué pasó y qué hacer, nunca dejar el panel en blanco (un blanco se lee
// como "el sistema está caído" y dispara una llamada al soporte).
function Vacio({ icon, titulo, texto, accion }) {
  return (
    <div style={{ textAlign: 'center', padding: '26px 12px', border: '1.5px dashed var(--line)', borderRadius: 12 }}>
      <div style={{ fontSize: 30 }}>{icon}</div>
      <p style={{ marginTop: 6, fontWeight: 700 }}>{titulo}</p>
      {texto && (
        <p className="muted" style={{ fontSize: 12.5, maxWidth: 560, margin: '4px auto 14px' }}>{texto}</p>
      )}
      {accion}
    </div>
  );
}

/**
 * Vista previa de una evidencia adjuntada por WhatsApp.
 *
 * Se baja como blob en vez de poner la ruta en un <img src>: el endpoint exige
 * el token de sesión y una etiqueta <img> no puede mandar la cabecera
 * Authorization. Además, así un 404 se ve como un aviso legible en lugar del
 * icono de imagen rota, que no dice si falta el archivo o falló el permiso.
 *
 * El objectURL se libera al desmontar; sin eso, abrir veinte fichas deja veinte
 * imágenes retenidas en memoria durante toda la sesión.
 */
function Evidencia({ ev }) {
  const [url, setUrl] = useState(null);
  const [error, setError] = useState('');
  const [cargando, setCargando] = useState(true);

  const visual = ev.tipo === 'imagen' || ev.tipo === 'video';

  useEffect(() => {
    if (!visual) { setCargando(false); return undefined; }
    let vivo = true;
    let creada = null;

    fetchApiBlob(`/innomax/evidencias/${ev.id}`, `evidencia-${ev.id}`)
      .then(({ blob }) => {
        if (!vivo) return;
        creada = URL.createObjectURL(blob);
        setUrl(creada);
      })
      .catch((e) => { if (vivo) setError(e.message || 'No se pudo cargar'); })
      .finally(() => { if (vivo) setCargando(false); });

    return () => { vivo = false; if (creada) URL.revokeObjectURL(creada); };
  }, [ev.id, visual]);

  const icono = ev.tipo === 'imagen' ? '🖼️' : ev.tipo === 'video' ? '🎬' : ev.tipo === 'audio' ? '🎙️' : '📎';

  return (
    <div style={{ border: '1px solid var(--line)', borderRadius: 10, padding: '10px 12px' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
        <strong style={{ fontSize: 13 }}>{icono} {ev.tipo || 'archivo'}</strong>
        <span className="muted" style={{ fontSize: 11.5 }}>{fmtDate(ev.created_at)}</span>
      </div>
      {ev.descripcion && <p style={{ margin: '5px 0 0', fontSize: 13 }}>{ev.descripcion}</p>}

      {visual && (
        <div style={{ marginTop: 8 }}>
          {cargando && <div className="muted" style={{ fontSize: 12.5 }}>Cargando el archivo…</div>}
          {error && (
            <div style={{ fontSize: 12.5, color: 'var(--danger, #c0392b)' }}>
              No se pudo mostrar: {error}
            </div>
          )}
          {url && ev.tipo === 'imagen' && (
            // Se abre a tamaño completo en otra pestaña: el técnico necesita
            // ampliar para leer un número de serie o ver un piloto apagado.
            <a href={url} target="_blank" rel="noreferrer" title="Ver a tamaño completo">
              <img
                src={url}
                alt={ev.descripcion || 'Evidencia enviada por WhatsApp'}
                style={{ maxWidth: '100%', maxHeight: 420, borderRadius: 8, display: 'block', border: '1px solid var(--line)' }}
              />
            </a>
          )}
          {url && ev.tipo === 'video' && (
            <video src={url} controls style={{ maxWidth: '100%', maxHeight: 420, borderRadius: 8, display: 'block' }} />
          )}
        </div>
      )}

      {!visual && (
        <div className="muted" style={{ marginTop: 6, fontSize: 12.5 }}>
          Este tipo de archivo no se previsualiza.
        </div>
      )}

      <div style={{ marginTop: 6, fontFamily: 'ui-monospace, monospace', fontSize: 11, wordBreak: 'break-all', color: 'var(--muted)' }}>
        {ev.mime || ''}{ev.wa_id ? ` · wa:${ev.wa_id}` : ''}
      </div>
    </div>
  );
}

function Dato({ label, valor, mono }) {
  return (
    <div style={{ background: 'var(--panel-2, rgba(0,0,0,.04))', borderRadius: 8, padding: '9px 11px', minWidth: 0 }}>
      <div style={{ fontSize: 10, color: 'var(--muted)', fontWeight: 700, textTransform: 'uppercase', letterSpacing: .3 }}>{label}</div>
      <div style={{ fontSize: 13, fontWeight: 600, marginTop: 3, wordBreak: 'break-word', fontFamily: mono ? 'ui-monospace, monospace' : undefined }}>
        {valor == null || valor === '' ? <span className="muted" style={{ fontWeight: 400 }}>—</span> : valor}
      </div>
    </div>
  );
}

const FILTROS_VACIOS = { estado: '', sede_id: '', sistema_id: '', desde: '', hasta: '' };

export function InnomaxIncidenciasView({ toast: toastProp, routeParams }) {
  const ft = useToast();
  const aviso = toastProp || ft?.toast || (() => {});
  const { dialog, dialogEl } = useDialog();

  // ── Filtros y listado ───────────────────────────────────────────────────
  const [filtros, setFiltros] = useState(FILTROS_VACIOS);
  const [page, setPage] = useState(1);
  const [lista, setLista] = useState(null);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState('');

  // Catálogos de los selects. Se cargan aparte porque su fallo NO debe tumbar
  // la bandeja: sin sedes se sigue pudiendo filtrar por estado y por fecha.
  const [sedes, setSedes] = useState([]);
  const [sistemas, setSistemas] = useState([]);
  const [catalogoError, setCatalogoError] = useState('');
  const [resumen, setResumen] = useState(null);

  // ── Ficha del ticket ────────────────────────────────────────────────────
  const [abierto, setAbierto] = useState(null);      // número del ticket abierto
  const [ficha, setFicha] = useState(null);
  const [fichaCargando, setFichaCargando] = useState(false);
  const [fichaError, setFichaError] = useState('');
  const [tab, setTab] = useState('detalle');
  const [modalCambio, setModalCambio] = useState(null); // { estado, nota }
  const [guardando, setGuardando] = useState(false);

  // ── Formularios de escritura de la ficha ────────────────────────────────
  // Un modal por operación y no uno solo con pestañas: editar datos, asignar
  // técnico, anotar, cerrar y reabrir tienen reglas distintas (el cierre exige
  // solución, la reapertura exige motivo) y un formulario único obligaría a
  // decidir en tiempo de render qué es obligatorio, que es como se cuelan los
  // cierres en blanco que este módulo trata de evitar.
  const [modalEditar, setModalEditar] = useState(null);   // { sede_id, sistema_id, equipo_id, falla, descripcion, prioridad }
  const [modalTecnico, setModalTecnico] = useState(null); // { tecnico, nota }
  // Innomax Pase: catálogo de técnicos para asignar eligiendo (no tipeando) y
  // el modo de atención (bot/humano) del número que reportó.
  const paseOn = useInnomaxPase();
  const [tecnicosCat, setTecnicosCat] = useState([]);
  const [atencion, setAtencion] = useState(null); // {numero, modo} del ticket abierto
  const [modalNota, setModalNota] = useState(null);       // { nota }
  const [modalCierre, setModalCierre] = useState(null);   // { solucion, tecnico }

  useEffect(() => {
    if (!paseOn) { setTecnicosCat([]); return; }
    let alive = true;
    apiFetch('/innomax/tecnicos').then(r => { if (alive) setTecnicosCat(asArray(r?.items)); }).catch(() => {});
    return () => { alive = false; };
  }, [paseOn]);
  const [modalReabrir, setModalReabrir] = useState(null); // { motivo, estado }
  const [errorCampo, setErrorCampo] = useState('');       // validación previa, junto al campo que falla

  // Equipos del desplegable de edición. Se piden al abrir el formulario y no al
  // montar la vista porque dependen de la sede elegida en ese momento.
  const [equipos, setEquipos] = useState([]);
  const [equiposCargando, setEquiposCargando] = useState(false);

  const qs = useMemo(() => {
    const p = new URLSearchParams();
    if (filtros.estado) p.set('estado', filtros.estado);
    if (filtros.sede_id) p.set('sede_id', filtros.sede_id);
    if (filtros.sistema_id) p.set('sistema_id', filtros.sistema_id);
    if (filtros.desde) p.set('desde', filtros.desde);
    if (filtros.hasta) p.set('hasta', filtros.hasta);
    p.set('per_page', '25');
    p.set('page', String(page));
    return p.toString();
  }, [filtros, page]);

  const cargar = useCallback(async () => {
    setCargando(true); setError('');
    try {
      const r = await apiFetch(`/innomax/tickets?${qs}`);
      setLista(r || { items: [], total: 0, page: 1, last_page: 1, per_page: 25 });
    } catch (e) {
      setError(e?.message || 'No se pudieron cargar las incidencias.');
      setLista(null);
    } finally {
      setCargando(false);
    }
  }, [qs]);

  useEffect(() => { cargar(); }, [cargar]);

  // Catálogos + resumen: una sola vez. El resumen da los contadores por estado
  // de TODA la empresa (no del filtro), y así se rotula en la interfaz.
  useEffect(() => {
    let vivo = true;
    Promise.all([
      apiFetch('/innomax/sedes').catch(() => null),
      apiFetch('/innomax/sistemas').catch(() => null),
    ]).then(([s, sis]) => {
      if (!vivo) return;
      setSedes(asArray(s?.items));
      setSistemas(asArray(sis?.items));
      if (!s || !sis) setCatalogoError('No se pudieron cargar sedes o sistemas: esos dos filtros quedan deshabilitados.');
    });
    apiFetch('/innomax/resumen')
      .then((r) => { if (vivo) setResumen(r || null); })
      .catch(() => { if (vivo) setResumen(null); });
    return () => { vivo = false; };
  }, []);

  // Abrir por URL (…/incidencias/INC-2026-0128) sin inventar endpoint: la ficha
  // se pide por número, que es justo lo que espera GET /innomax/tickets/{numero}.
  useEffect(() => {
    const n = routeParams?.numero || routeParams?.id;
    if (n) setAbierto(String(n));
  }, [routeParams]);

  const cargarFicha = useCallback(async (numero) => {
    setFichaCargando(true); setFichaError('');
    try {
      const r = await apiFetch(`/innomax/tickets/${encodeURIComponent(numero)}`);
      setFicha(r || null);
      if (!r?.ticket) setFichaError('La respuesta no trajo el ticket.');
    } catch (e) {
      setFicha(null);
      setFichaError(e?.message || 'No se pudo cargar la incidencia.');
    } finally {
      setFichaCargando(false);
    }
  }, []);

  useEffect(() => {
    if (!abierto) { setFicha(null); setFichaError(''); return; }
    setTab('detalle');
    cargarFicha(abierto);
  }, [abierto, cargarFicha]);

  const cambiarFiltro = (campo, valor) => {
    setPage(1); // cambiar de filtro sin volver a la página 1 muestra "sin resultados" cuando sí los hay
    setFiltros((f) => ({ ...f, [campo]: valor }));
  };

  const items = asArray(lista?.items);
  const total = Number(lista?.total || 0);
  const lastPage = Math.max(1, Number(lista?.last_page || 1));
  const hayFiltros = Object.values(filtros).some(Boolean);
  const porEstado = resumen?.por_estado || {};
  const kpis = resumen?.kpis || null;

  const ticket = ficha?.ticket || null;
  const evidencias = asArray(ficha?.evidencias);
  const historial = asArray(ficha?.historial);
  // El bot de WhatsApp marca canal='whatsapp'; también sirve el número de origen
  // por si un ticket llegó por otro canal automático con el mismo rastro.
  const deBot = !!ticket && (String(ticket.canal || '').toLowerCase() === 'whatsapp' || !!ticket.numero_origen);
  const cerrada = !!ticket && ticket.estado === ESTADO_CERRADO;

  // La solución NO es una columna del ticket: se guarda como la nota del
  // movimiento que lo cerró. Se busca la ÚLTIMA línea que llevó a "resuelta"
  // porque un ticket reabierto y vuelto a cerrar tiene varias, y la que vale es
  // la de este cierre. Si no hay ninguna, no se muestra nada: el ticket puede
  // haberse cerrado con el endpoint antiguo, y fabricar un texto sería mentir.
  const cierre = (() => {
    for (let i = historial.length - 1; i >= 0; i -= 1) {
      const h = historial[i];
      if (h?.estado_nuevo === ESTADO_CERRADO && h?.nota) return h;
    }
    return null;
  })();

  // ── Escrituras sobre el ticket ──────────────────────────────────────────
  // Endpoints: /estado (mover), y los de InnomaxTicketController: el ticket a
  // secas (editar), /tecnico, /nota, /cerrar y /reabrir. Cada uno deja línea en
  // la bitácora, así que tras guardar SIEMPRE se recarga la ficha: si no, el
  // historial recién escrito no aparece y el usuario repite la operación.
  const refrescar = useCallback(async (numero) => {
    await Promise.all([cargarFicha(numero), cargar()]);
    // El resumen es de toda la empresa (chips y KPIs); su fallo no debe romper
    // el guardado, que ya está hecho en el servidor.
    apiFetch('/innomax/resumen').then((x) => setResumen(x || null)).catch(() => {});
  }, [cargarFicha, cargar]);

  /**
   * POST genérico de la ficha. Devuelve true si guardó, para que quien llama
   * decida si cierra su modal; los errores se enseñan en diálogo y el modal se
   * queda abierto con lo escrito, que es lo contrario de perder el texto.
   */
  const guardar = async (ruta, cuerpo, mensajeOk, titulo) => {
    if (!ticket) return false;
    setGuardando(true);
    try {
      const r = await apiFetch(`/innomax/tickets/${ticket.id}${ruta}`, {
        method: 'POST',
        body: JSON.stringify(cuerpo),
      });
      if (r?.sin_cambios) aviso(r.message || 'No había nada que cambiar: no se registró nada.', 'warning');
      else aviso(mensajeOk, 'success');
      await refrescar(ticket.numero);
      return true;
    } catch (e) {
      await dialog.alert({
        icon: '⚠️',
        title: titulo,
        text: e?.message || 'La API rechazó la operación. Vuelve a intentarlo.',
      });
      return false;
    } finally {
      setGuardando(false);
    }
  };

  const enviarCambio = async () => {
    if (!ticket || !modalCambio) return;
    const destino = modalCambio.estado;
    if (!ESTADO_POR_ID[destino]) { aviso('Elige un estado válido.', 'warning'); return; }
    if (destino === ESTADO_CERRADO) {
      // Resolver tiene su propio formulario porque exige la solución escrita;
      // permitirlo aquí volvería a abrir la puerta al cierre en blanco.
      aviso('Para resolverla usa «Cerrar incidencia»: hay que dejar escrita la solución.', 'warning');
      return;
    }
    if (destino === ticket.estado) {
      aviso('El backend ignora un cambio al mismo estado y no escribiría el historial. Elige otro estado.', 'warning');
      return;
    }
    const ok = await guardar('/estado', { estado: destino, nota: (modalCambio.nota || '').trim() },
      `${ticket.numero} → ${infoEstado(destino).label}.`, 'No se pudo cambiar el estado');
    if (ok) setModalCambio(null);
  };

  const abrirCambio = () => {
    if (!ticket) return;
    // Sugerencia de destino: el siguiente paso del flujo, sin llegar nunca a
    // "resuelta" (eso es cerrar, y va por su formulario). Evita el clic de más.
    const abiertos = ESTADOS.filter((e) => e.id !== ESTADO_CERRADO);
    const idx = abiertos.findIndex((e) => e.id === ticket.estado);
    const sugerido = abiertos[Math.min(abiertos.length - 1, (idx < 0 ? -1 : idx) + 1)]?.id || 'evaluacion';
    setModalCambio({ estado: sugerido, nota: '' });
  };

  // Equipos de una sede para el desplegable de edición. Su fallo no bloquea el
  // formulario: se sigue pudiendo corregir la falla, la sede o la prioridad.
  const cargarEquipos = useCallback(async (sedeId) => {
    setEquiposCargando(true);
    try {
      const r = await apiFetch(`/innomax/equipos${sedeId ? `?sede_id=${encodeURIComponent(sedeId)}` : ''}`);
      setEquipos(asArray(r?.items));
    } catch (e) {
      setEquipos([]);
    } finally {
      setEquiposCargando(false);
    }
  }, []);

  const abrirEditar = () => {
    if (!ticket) return;
    setErrorCampo('');
    // Los selects son controlados: null se representa como '' porque un <select>
    // con value={null} pasa a no controlado y React avisa por consola en cada tecla.
    const f = {
      sede_id: ticket.sede_id ?? '',
      sistema_id: ticket.sistema_id ?? '',
      equipo_id: ticket.equipo_id ?? '',
      falla: ticket.falla || '',
      descripcion: ticket.descripcion || '',
      prioridad: String(ticket.prioridad || 'media').toLowerCase(),
    };
    setModalEditar(f);
    cargarEquipos(f.sede_id);
  };

  // Cambiar de sede vacía el equipo: el backend rechaza un equipo instalado en
  // otra sede (mandaría al técnico al local equivocado), así que se limpia aquí
  // en vez de dejar que el guardado falle con un 422 después de todo el formulario.
  const cambiarSedeEdicion = (valor) => {
    setModalEditar((m) => ({ ...m, sede_id: valor, equipo_id: '' }));
    cargarEquipos(valor);
  };

  const enviarEdicion = async () => {
    if (!ticket || !modalEditar) return;
    const falla = (modalEditar.falla || '').trim();
    if (!falla) { setErrorCampo('falla'); aviso('La falla no puede quedar vacía.', 'warning'); return; }
    setErrorCampo('');

    const num = (v) => (v === '' || v == null ? null : Number(v));
    const ok = await guardar('', {
      sede_id: num(modalEditar.sede_id),
      sistema_id: num(modalEditar.sistema_id),
      equipo_id: num(modalEditar.equipo_id),
      falla,
      descripcion: (modalEditar.descripcion || '').trim(),
      prioridad: modalEditar.prioridad,
    }, `${ticket.numero} actualizada.`, 'No se pudo guardar la edición');
    if (ok) setModalEditar(null);
  };

  const enviarTecnico = async () => {
    if (!ticket || !modalTecnico) return;
    const tecnico = (modalTecnico.tecnico || '').trim();
    const ok = await guardar('/tecnico', { tecnico, nota: (modalTecnico.nota || '').trim() },
      tecnico ? `${ticket.numero} asignada a ${tecnico}.` : `${ticket.numero} quedó sin técnico asignado.`,
      'No se pudo asignar el técnico');
    if (ok) setModalTecnico(null);
  };

  const enviarNota = async () => {
    if (!ticket || !modalNota) return;
    const nota = (modalNota.nota || '').trim();
    if (nota.length < MIN_NOTA) { setErrorCampo('nota'); aviso('Escribe la nota antes de guardarla.', 'warning'); return; }
    setErrorCampo('');
    const ok = await guardar('/nota', { nota }, 'Nota añadida a la bitácora.', 'No se pudo guardar la nota');
    if (ok) { setModalNota(null); setTab('historial'); }
  };

  const enviarCierre = async () => {
    if (!ticket || !modalCierre) return;
    const solucion = (modalCierre.solucion || '').trim();
    // La misma exigencia que el backend, comprobada antes de salir: así el aviso
    // aparece junto al campo y no como un 422 anónimo después del viaje.
    if (solucion.length < MIN_SOLUCION) {
      setErrorCampo('solucion');
      aviso(`Describe la solución (al menos ${MIN_SOLUCION} caracteres).`, 'warning');
      return;
    }
    setErrorCampo('');
    const ok = await guardar('/cerrar', { solucion, tecnico: (modalCierre.tecnico || '').trim() },
      `${ticket.numero} resuelta.`, 'No se pudo cerrar la incidencia');
    if (ok) setModalCierre(null);
  };

  const enviarReapertura = async () => {
    if (!ticket || !modalReabrir) return;
    const motivo = (modalReabrir.motivo || '').trim();
    if (motivo.length < MIN_NOTA) {
      setErrorCampo('motivo');
      aviso('Explica por qué se reabre.', 'warning');
      return;
    }
    setErrorCampo('');

    // Confirmación explícita: reabrir anula el cierre anterior (se borra la
    // fecha de cierre) y el ticket vuelve a contar como abierto en los KPIs.
    const seguro = await dialog.confirm({
      title: `¿Reabrir ${ticket.numero}?`,
      text: 'Se borrará la fecha de cierre y la incidencia volverá a la bandeja de abiertas. La solución que se registró al cerrarla queda en el historial.',
      danger: true,
    });
    if (!seguro) return;

    const ok = await guardar('/reabrir', { motivo, estado: modalReabrir.estado },
      `${ticket.numero} reabierta.`, 'No se pudo reabrir la incidencia');
    if (ok) setModalReabrir(null);
  };

  return (
    <section className="panel span-12 inx">
      <div className="panel-head">
        <div>
          <h2 style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span aria-hidden="true" style={{ width: 6, height: 20, borderRadius: 3, background: AZUL, display: 'inline-block' }} />
            Incidencias de servicio
          </h2>
          <p className="muted">
            Tickets de campo (CCTV, contra incendios, control de acceso, redes, energía). Los filtros consultan la API:
            lo que ves es todo lo que hay, no solo esta página.
          </p>
        </div>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
          <Button size="sm" onClick={cargar} disabled={cargando}>{cargando ? '…' : '↻ Actualizar'}</Button>
        </div>
      </div>

      {kpis && (
        <section className="kpi-grid">
          <Kpi title="Incidencias abiertas" value={intFmt(kpis.incidencias_abiertas)} detail="Todo lo no resuelto" tone={Number(kpis.incidencias_abiertas) > 0 ? 'warning' : 'success'} />
          <Kpi title="Tickets del mes" value={intFmt(kpis.tickets_mes)} detail="Mes calendario en curso" />
          <Kpi title="Sedes atendidas" value={intFmt(kpis.sedes)} detail="Activas" />
          <Kpi title="Equipos en cartera" value={intFmt(kpis.equipos)} detail="Bajo mantenimiento" />
        </section>
      )}

      {/* Chips de estado: filtran y a la vez muestran el conteo global. Se rotula
          "en total" para que nadie los lea como el conteo del filtro activo. */}
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', margin: '12px 0 8px', alignItems: 'center' }}>
        <button
          type="button" className="pos-sale-chip"
          onClick={() => cambiarFiltro('estado', '')}
          style={{
            border: `1px solid ${!filtros.estado ? AZUL : 'var(--line)'}`,
            background: !filtros.estado ? AZUL : 'transparent',
            color: !filtros.estado ? '#fff' : 'var(--ink)',
            borderRadius: 999, padding: '4px 12px', fontSize: 12.5, fontWeight: 700, cursor: 'pointer',
          }}
        >
          Todas{resumen ? ` (${intFmt(Object.values(porEstado).reduce((a, b) => a + Number(b || 0), 0))})` : ''}
        </button>
        {ESTADOS.map((e) => {
          const activo = filtros.estado === e.id;
          return (
            <button
              key={e.id} type="button"
              onClick={() => cambiarFiltro('estado', activo ? '' : e.id)}
              aria-pressed={activo}
              style={{
                display: 'inline-flex', alignItems: 'center', gap: 6, cursor: 'pointer',
                borderRadius: 999, padding: '4px 12px', fontSize: 12.5, fontWeight: 700,
                color: activo ? '#fff' : e.color,
                background: activo ? e.color : `color-mix(in srgb, ${e.color} 12%, transparent)`,
                border: `1px solid color-mix(in srgb, ${e.color} 45%, transparent)`,
              }}
            >
              <span aria-hidden="true">{e.icon}</span>
              {e.label}
              {resumen && <span style={{ opacity: .85 }}>· {intFmt(porEstado[e.id] || 0)}</span>}
            </button>
          );
        })}
        {resumen && <span className="muted" style={{ fontSize: 11.5 }}>conteos en total, no del filtro</span>}
      </div>

      <div className="grid-12" style={{ gap: 10, alignItems: 'end' }}>
        <div className="span-3">
          <Field label="Sede" hint={sedes.length ? undefined : 'Sin sedes cargadas'}>
            <select value={filtros.sede_id} onChange={(e) => cambiarFiltro('sede_id', e.target.value)} disabled={!sedes.length}>
              <option value="">Todas las sedes</option>
              {sedes.map((s) => <option key={s.id} value={s.id}>{s.nombre}{s.distrito ? ` · ${s.distrito}` : ''}</option>)}
            </select>
          </Field>
        </div>
        <div className="span-3">
          {/* Sin reordenar: el backend devuelve los sistemas en el mismo orden con
              el que el bot los numera por WhatsApp; cambiarlo haría que el "2" del
              cliente y el "2" del panel fueran sistemas distintos. */}
          <Field label="Sistema" hint={sistemas.length ? undefined : 'Sin sistemas cargados'}>
            <select value={filtros.sistema_id} onChange={(e) => cambiarFiltro('sistema_id', e.target.value)} disabled={!sistemas.length}>
              <option value="">Todos los sistemas</option>
              {sistemas.map((s) => <option key={s.id} value={s.id}>{s.icono ? `${s.icono} ` : ''}{s.nombre}</option>)}
            </select>
          </Field>
        </div>
        <div className="span-2">
          <Field label="Desde">
            <input type="date" value={filtros.desde} onChange={(e) => cambiarFiltro('desde', e.target.value)} />
          </Field>
        </div>
        <div className="span-2">
          <Field label="Hasta">
            <input type="date" value={filtros.hasta} onChange={(e) => cambiarFiltro('hasta', e.target.value)} />
          </Field>
        </div>
        <div className="span-2" style={{ paddingBottom: 4 }}>
          <Button size="sm" onClick={() => { setFiltros(FILTROS_VACIOS); setPage(1); }} disabled={!hayFiltros}>
            Limpiar filtros
          </Button>
        </div>
      </div>

      {catalogoError && <p className="muted" style={{ fontSize: 12, marginTop: 6 }}>⚠️ {catalogoError}</p>}

      {error && (
        <div style={{ marginTop: 12 }}>
          <Vacio
            icon="🔌"
            titulo="No se pudo consultar la bandeja"
            texto={error}
            accion={<Button variant="primary" onClick={cargar}>Reintentar</Button>}
          />
        </div>
      )}

      {!error && cargando && <p className="muted" style={{ marginTop: 14 }}>Cargando incidencias…</p>}

      {!error && !cargando && items.length === 0 && (
        <div style={{ marginTop: 12 }}>
          <Vacio
            icon={hayFiltros ? '🔍' : '📭'}
            titulo={hayFiltros ? 'Ninguna incidencia coincide con estos filtros.' : 'Todavía no hay incidencias registradas.'}
            texto={hayFiltros
              ? 'Nada se perdió: los tickets siguen ahí. Prueba a ampliar el rango de fechas o a quitar el filtro de sede.'
              : 'Los tickets entran por el bot de WhatsApp con el formato INC-AAAA-NNNN. En cuanto llegue el primero, aparecerá aquí.'}
            accion={hayFiltros ? <Button variant="primary" onClick={() => { setFiltros(FILTROS_VACIOS); setPage(1); }}>Quitar filtros</Button> : null}
          />
        </div>
      )}

      {!error && !cargando && items.length > 0 && (
        <>
          {/* La tabla se desborda dentro de SU caja: la página nunca hace scroll
              horizontal, que en móvil descoloca el menú y el encabezado. */}
          <div style={{ overflowX: 'auto', border: '1px solid var(--line)', borderRadius: 12, marginTop: 12 }}>
            <table className="std-table" style={{ minWidth: 860 }}>
              <thead>
                <tr>
                  <th style={{ width: 132 }}>N°</th>
                  <th>Falla</th>
                  <th style={{ width: 128 }}>Estado</th>
                  <th style={{ width: 82 }}>Prioridad</th>
                  <th style={{ width: 150 }}>Sede</th>
                  <th style={{ width: 120 }}>Sistema</th>
                  <th style={{ width: 160 }}>Cliente</th>
                  <th style={{ width: 150 }}>Abierta</th>
                </tr>
              </thead>
              <tbody>
                {items.map((t) => (
                  <tr
                    key={t.id}
                    onClick={() => setAbierto(t.numero)}
                    style={{ cursor: 'pointer', background: abierto === t.numero ? `color-mix(in srgb, ${AZUL} 8%, transparent)` : undefined }}
                  >
                    <td>
                      <button
                        type="button"
                        onClick={(e) => { e.stopPropagation(); setAbierto(t.numero); }}
                        style={{ background: 'none', border: 'none', padding: 0, cursor: 'pointer', font: 'inherit', fontWeight: 800, color: AZUL, textDecoration: 'underline', textUnderlineOffset: 2 }}
                      >
                        {t.numero || `#${t.id}`}
                      </button>
                    </td>
                    <td style={{ minWidth: 220 }}>{t.falla || <span className="muted">Sin descripción</span>}</td>
                    <td><EstadoChip estado={t.estado} size="sm" /></td>
                    <td><PrioridadChip prioridad={t.prioridad} /></td>
                    {/* LEFT JOIN: sede/sistema/cliente pueden venir null (ticket
                        abierto por teléfono sin equipo asignado). Se dice, no se rellena. */}
                    <td>{t.sede || <span className="muted">Sin sede</span>}</td>
                    <td>{t.sistema || <span className="muted">Sin sistema</span>}</td>
                    <td>{t.cliente || <span className="muted">Sin cliente</span>}</td>
                    <td style={{ whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}>{fmtDate(t.created_at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginTop: 10 }}>
            <span className="muted" style={{ fontSize: 12.5 }}>
              {intFmt(total)} incidencia{total === 1 ? '' : 's'} · página {lista?.page || page} de {lastPage}
            </span>
            <div style={{ display: 'flex', gap: 6 }}>
              <Button size="sm" onClick={() => setPage((p) => Math.max(1, p - 1))} disabled={(lista?.page || page) <= 1}>← Anterior</Button>
              <Button size="sm" onClick={() => setPage((p) => Math.min(lastPage, p + 1))} disabled={(lista?.page || page) >= lastPage}>Siguiente →</Button>
            </div>
          </div>
        </>
      )}

      {/* ── Ficha del ticket ─────────────────────────────────────────────── */}
      <Drawer open={!!abierto} width="lg" title={abierto || 'Incidencia'} onClose={() => setAbierto(null)}>
        {fichaCargando && <p className="muted">Cargando la ficha…</p>}

        {!fichaCargando && fichaError && (
          <Vacio
            icon="⚠️"
            titulo="No se pudo abrir la incidencia"
            texto={fichaError}
            accion={<Button variant="primary" onClick={() => cargarFicha(abierto)}>Reintentar</Button>}
          />
        )}

        {!fichaCargando && !fichaError && ticket && (
          <>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap', alignItems: 'flex-start' }}>
              <div style={{ minWidth: 0 }}>
                <div style={{ fontSize: 12, color: 'var(--muted)', fontWeight: 700 }}>{ticket.numero}</div>
                <h3 style={{ margin: '2px 0 6px', fontSize: 17, color: AZUL }}>{ticket.falla || 'Incidencia sin título'}</h3>
                <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                  <EstadoChip estado={ticket.estado} />
                  <PrioridadChip prioridad={ticket.prioridad} />
                  {ticket.cerrado_at && <span className="muted" style={{ fontSize: 12 }}>Cerrada el {fmtDate(ticket.cerrado_at)}</span>}
                </div>
              </div>
              {/* Acciones de la ficha. Cerrar y Reabrir NUNCA aparecen a la vez:
                  son la misma decisión en los dos sentidos, y verlas juntas
                  invita a pulsar la que no toca. */}
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                <Button size="sm" onClick={abrirEditar}>✏️ Editar</Button>
                <Button size="sm" onClick={() => { setErrorCampo(''); setModalTecnico({ tecnico: ticket.tecnico || '', nota: '' }); }}>
                  👷 Técnico
                </Button>
                <Button size="sm" onClick={() => { setErrorCampo(''); setModalNota({ nota: '' }); }}>📝 Nota</Button>
                {cerrada ? (
                  <Button size="sm" onClick={() => { setErrorCampo(''); setModalReabrir({ motivo: '', estado: 'pendiente' }); }}>
                    ↩️ Reabrir
                  </Button>
                ) : (
                  <>
                    <Button size="sm" onClick={abrirCambio}>Cambiar estado</Button>
                    <Button size="sm" variant="primary" onClick={() => { setErrorCampo(''); setModalCierre({ solucion: '', tecnico: ticket.tecnico || '' }); }}>
                      ✅ Cerrar
                    </Button>
                  </>
                )}
              </div>
            </div>

            <div className="cash-tabs" style={{ margin: '14px 0 12px' }}>
              {[
                ['detalle', 'Detalle'],
                ['historial', `Historial${historial.length ? ` (${historial.length})` : ''}`],
                ['evidencias', `Evidencias${evidencias.length ? ` (${evidencias.length})` : ''}`],
                ...(deBot ? [['conversacion', 'Conversación del bot']] : []),
              ].map(([k, l]) => (
                <button key={k} type="button" className={tab === k ? 'active' : ''} onClick={() => setTab(k)}>{l}</button>
              ))}
            </div>

            {tab === 'detalle' && (
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 8 }}>
                <Dato label="Cliente" valor={ticket.cliente} />
                <Dato label="Sede" valor={ticket.sede} />
                <Dato label="Sistema" valor={ticket.sistema} />
                <Dato label="Equipo (id)" valor={ticket.equipo_id} />
                <Dato label="Técnico" valor={ticket.tecnico} />
                <Dato label="Canal" valor={ticket.canal} />
                <Dato label="Abierta" valor={fmtDate(ticket.abierto_at || ticket.created_at)} />
                <Dato label="Cierre" valor={ticket.cerrado_at ? fmtDate(ticket.cerrado_at) : null} />
                <div style={{ gridColumn: '1 / -1' }}>
                  <Dato label="Descripción reportada" valor={ticket.descripcion} />
                </div>

                {/* El cierre se destaca en verde y arriba del historial: es lo
                    primero que busca quien vuelve a abrir la ficha meses después
                    porque la misma falla se repitió. */}
                {cierre && (
                  <div style={{
                    gridColumn: '1 / -1', borderRadius: 10, padding: '10px 12px',
                    border: `1px solid color-mix(in srgb, ${VERDE} 40%, transparent)`,
                    background: `color-mix(in srgb, ${VERDE} 8%, transparent)`,
                  }}>
                    <div style={{ fontSize: 10, fontWeight: 700, color: VERDE, textTransform: 'uppercase', letterSpacing: .3 }}>
                      Solución registrada al cerrar
                    </div>
                    <p style={{ margin: '4px 0 0', fontSize: 13, whiteSpace: 'pre-wrap' }}>{cierre.nota}</p>
                    <p className="muted" style={{ margin: '4px 0 0', fontSize: 11.5 }}>
                      {cierre.usuario ? `Por ${cierre.usuario}` : 'Sin usuario registrado'} · {fmtDate(cierre.created_at)}
                    </p>
                  </div>
                )}
                {cerrada && !cierre && (
                  <p className="muted" style={{ gridColumn: '1 / -1', margin: 0, fontSize: 12 }}>
                    Esta incidencia se cerró sin dejar la solución escrita (cierres anteriores a este formulario).
                    Lo que haya quedado del cierre está en el historial.
                  </p>
                )}
              </div>
            )}

            {tab === 'historial' && (
              historial.length === 0 ? (
                <Vacio
                  icon="🧾"
                  titulo="Sin movimientos registrados."
                  texto="La bitácora se escribe con cada cambio de estado. Este ticket sigue como lo dejó quien lo abrió."
                />
              ) : (
                // Orden ascendente tal como llega: es la línea de tiempo que
                // sustenta el SLA; invertirla haría leer el cierre antes de la apertura.
                <ol style={{ listStyle: 'none', margin: 0, padding: 0, borderLeft: `2px solid color-mix(in srgb, ${AZUL} 25%, transparent)` }}>
                  {historial.map((h) => (
                    <li key={h.id} style={{ position: 'relative', padding: '0 0 16px 16px' }}>
                      <i aria-hidden="true" style={{
                        position: 'absolute', left: -6, top: 5, width: 10, height: 10, borderRadius: '50%',
                        background: infoEstado(h.estado_nuevo).color, border: '2px solid var(--panel, #fff)',
                      }} />
                      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                        {h.estado_anterior && <><EstadoChip estado={h.estado_anterior} size="sm" /><span className="muted">→</span></>}
                        <EstadoChip estado={h.estado_nuevo} size="sm" />
                        <span className="muted" style={{ fontSize: 11.5 }}>{fmtDate(h.created_at)}</span>
                      </div>
                      {h.nota && <p style={{ margin: '5px 0 0', fontSize: 13 }}>{h.nota}</p>}
                      <p className="muted" style={{ margin: '3px 0 0', fontSize: 11.5 }}>
                        {h.usuario ? `Por ${h.usuario}` : 'Sin usuario registrado'}
                      </p>
                    </li>
                  ))}
                </ol>
              )
            )}

            {tab === 'evidencias' && (
              evidencias.length === 0 ? (
                <Vacio
                  icon="◌"
                  titulo="Este ticket no trae adjuntos."
                  texto="Las fotos y videos llegan por el bot de WhatsApp cuando el cliente los envía al reportar la falla."
                />
              ) : (
                <div style={{ display: 'grid', gap: 8 }}>
                  {evidencias.map((ev) => <Evidencia key={ev.id} ev={ev} />)}
                </div>
              )
            )}

            {tab === 'conversacion' && (
              <div style={{ display: 'grid', gap: 10 }}>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 8 }}>
                  <Dato label="Canal de origen" valor={ticket.canal} />
                  <Dato label="Número que reportó" valor={ticket.numero_origen} mono />
                  {paseOn && ticket.numero_origen && (
                    <div style={{ gridColumn: '1 / -1', display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                      <PaseRibbon>¿Quién atiende a este número?</PaseRibbon>
                      {atencion?.numero === String(ticket.numero_origen) ? (
                        <div style={{ display: 'flex', background: 'var(--panel-2,#f4f7fa)', border: '1px solid var(--line,#dde4ec)', borderRadius: 9, padding: 2, gap: 2 }}>
                          {['bot', 'humano'].map(m => (
                            <button key={m} type="button"
                              onClick={async () => {
                                try {
                                  const r = await apiFetch(`/innomax/atencion/${ticket.numero_origen}`, { method: 'POST', body: { modo: m } });
                                  setAtencion({ numero: String(ticket.numero_origen), modo: r?.modo || m });
                                  aviso(r?.message || 'Listo.', 'success');
                                } catch (e) { aviso(e.message, 'danger'); }
                              }}
                              style={{ border: 0, borderRadius: 7, padding: '4px 12px', fontSize: 12, cursor: 'pointer',
                                fontWeight: atencion.modo === m ? 750 : 600,
                                background: atencion.modo === m ? 'var(--panel,#fff)' : 'transparent',
                                color: atencion.modo === m ? 'var(--primary,#067a6f)' : 'var(--muted,#64748b)' }}>
                              {m === 'bot' ? 'Bot' : 'Humano'}
                            </button>
                          ))}
                        </div>
                      ) : (
                        <Button size="sm" onClick={async () => {
                          try {
                            const r = await apiFetch(`/innomax/atencion/${ticket.numero_origen}`);
                            setAtencion({ numero: String(ticket.numero_origen), modo: r?.modo || 'bot' });
                          } catch (e) { aviso(e.message, 'danger'); }
                        }}>Ver / cambiar</Button>
                      )}
                      <span className="muted" style={{ fontSize: 11.5 }}>En «Humano», el bot se retira y sus mensajes avisan al titular.</span>
                    </div>
                  )}
                  <Dato label="Abierta por el bot" valor={fmtDate(ticket.abierto_at || ticket.created_at)} />
                </div>

                {/* Lo que el bot dejó grabado, presentado como los mensajes que
                    fueron. NO hay endpoint de conversación: el sistema no guarda
                    el transcript, y fabricar burbujas de diálogo sería inventarlo. */}
                <div style={{ border: '1px solid var(--line)', borderRadius: 12, padding: 12, display: 'grid', gap: 8 }}>
                  <div style={{ maxWidth: '85%', background: `color-mix(in srgb, ${AZUL} 8%, transparent)`, borderRadius: '12px 12px 12px 3px', padding: '9px 12px' }}>
                    <div style={{ fontSize: 10.5, fontWeight: 700, color: AZUL, textTransform: 'uppercase' }}>Falla reportada</div>
                    <div style={{ fontSize: 13, marginTop: 3 }}>{ticket.falla || '—'}</div>
                  </div>
                  {ticket.descripcion && (
                    <div style={{ maxWidth: '85%', background: `color-mix(in srgb, ${AZUL} 8%, transparent)`, borderRadius: '12px 12px 12px 3px', padding: '9px 12px' }}>
                      <div style={{ fontSize: 10.5, fontWeight: 700, color: AZUL, textTransform: 'uppercase' }}>Detalle que dictó el cliente</div>
                      <div style={{ fontSize: 13, marginTop: 3, whiteSpace: 'pre-wrap' }}>{ticket.descripcion}</div>
                    </div>
                  )}
                  <div style={{ maxWidth: '85%', marginLeft: 'auto', background: `color-mix(in srgb, ${VERDE} 12%, transparent)`, borderRadius: '12px 12px 3px 12px', padding: '9px 12px' }}>
                    <div style={{ fontSize: 10.5, fontWeight: 700, color: VERDE, textTransform: 'uppercase' }}>Respuesta del bot</div>
                    <div style={{ fontSize: 13, marginTop: 3 }}>
                      Incidencia registrada con el número <strong>{ticket.numero}</strong>
                      {ticket.sistema ? <> para el sistema <strong>{ticket.sistema}</strong></> : null}
                      {ticket.sede ? <> en <strong>{ticket.sede}</strong></> : null}.
                    </div>
                  </div>
                  {evidencias.length > 0 && (
                    <div style={{ maxWidth: '85%', background: `color-mix(in srgb, ${AZUL} 8%, transparent)`, borderRadius: 12, padding: '9px 12px' }}>
                      <div style={{ fontSize: 10.5, fontWeight: 700, color: AZUL, textTransform: 'uppercase' }}>Adjuntos enviados</div>
                      <div style={{ fontSize: 13, marginTop: 3 }}>
                        {evidencias.length} archivo{evidencias.length === 1 ? '' : 's'} por WhatsApp ·{' '}
                        <button type="button" onClick={() => setTab('evidencias')} style={{ background: 'none', border: 'none', padding: 0, font: 'inherit', color: AZUL, textDecoration: 'underline', cursor: 'pointer' }}>
                          verlos
                        </button>
                      </div>
                    </div>
                  )}
                </div>

                <p className="muted" style={{ fontSize: 11.5, margin: 0 }}>
                  Esto es el rastro que el bot guardó al crear el ticket (canal, número, falla, detalle y adjuntos).
                  El sistema no almacena el diálogo completo, así que no se muestra ningún mensaje adicional.
                </p>
              </div>
            )}
          </>
        )}
      </Drawer>

      {/* Cambio de estado. Se bloquea el cierre mientras guarda (onClose
          undefined) para no dejar a medias la transacción. */}
      <Modal
        open={!!modalCambio}
        title="Cambiar estado de la incidencia"
        onClose={guardando ? undefined : () => setModalCambio(null)}
        footer={
          <>
            <Button onClick={() => setModalCambio(null)} disabled={guardando}>Cancelar</Button>
            <Button variant="primary" onClick={enviarCambio} disabled={guardando || !modalCambio?.estado}>
              {guardando ? 'Guardando…' : 'Registrar'}
            </Button>
          </>
        }
      >
        {modalCambio && ticket && (
          <div style={{ display: 'grid', gap: 10 }}>
            <p className="muted" style={{ margin: 0, fontSize: 12.5 }}>
              {ticket.numero} · ahora en <EstadoChip estado={ticket.estado} size="sm" />
            </p>

            {/* "Resuelta" queda fuera del selector: cerrar exige la solución
                escrita y va por su propio formulario. Dejarla aquí permitiría
                cerrar en blanco, que es justo lo que inutiliza el historial. */}
            <Field label="Nuevo estado" hint="Para resolverla, usa el botón «Cerrar»: hay que describir la solución.">
              <select value={modalCambio.estado} onChange={(e) => setModalCambio((m) => ({ ...m, estado: e.target.value }))}>
                {ESTADOS.filter((e) => e.id !== ESTADO_CERRADO).map((e) => (
                  <option key={e.id} value={e.id} disabled={e.id === ticket.estado}>
                    {e.label}{e.id === ticket.estado ? ' (actual)' : ''}
                  </option>
                ))}
              </select>
            </Field>

            <Field label="Nota" hint="Qué se hizo o qué falta. Queda firmada con tu usuario y la hora en la bitácora.">
              <input
                type="text" value={modalCambio.nota} placeholder="Opcional"
                onChange={(e) => setModalCambio((m) => ({ ...m, nota: e.target.value }))}
              />
            </Field>

            {modalCambio.estado === ticket.estado && (
              <p style={{ margin: 0, fontSize: 12.5, color: '#b45309', fontWeight: 600 }}>
                Es el estado actual: el backend lo ignoraría y no quedaría nada en el historial. Elige otro.
              </p>
            )}
          </div>
        )}
      </Modal>

      {/* ── Editar los datos de la incidencia ─────────────────────────────── */}
      <Modal
        open={!!modalEditar}
        width="lg"
        title={ticket ? `✏️ Editar ${ticket.numero}` : 'Editar incidencia'}
        onClose={guardando ? undefined : () => setModalEditar(null)}
        footer={
          <>
            <Button onClick={() => setModalEditar(null)} disabled={guardando}>Cancelar</Button>
            <Button variant="primary" onClick={enviarEdicion} disabled={guardando}>
              {guardando ? 'Guardando…' : 'Guardar cambios'}
            </Button>
          </>
        }
      >
        {modalEditar && ticket && (
          <div style={{ display: 'grid', gap: 10 }}>
            <p className="muted" style={{ margin: 0, fontSize: 12.5 }}>
              Cada campo que cambies queda escrito en la bitácora con su valor anterior y el nuevo.
            </p>

            <div className="grid-12" style={{ gap: 10 }}>
              <div className="span-6">
                <Field label="Sede" hint={sedes.length ? 'Cambiarla vacía el equipo elegido.' : 'Sin sedes cargadas'}>
                  <select value={modalEditar.sede_id} onChange={(e) => cambiarSedeEdicion(e.target.value)} disabled={!sedes.length}>
                    <option value="">Sin sede</option>
                    {sedes.map((s) => <option key={s.id} value={s.id}>{s.nombre}{s.distrito ? ` · ${s.distrito}` : ''}</option>)}
                  </select>
                </Field>
              </div>
              <div className="span-6">
                <Field label="Sistema" hint={sistemas.length ? undefined : 'Sin sistemas cargados'}>
                  <select
                    value={modalEditar.sistema_id} disabled={!sistemas.length}
                    onChange={(e) => setModalEditar((m) => ({ ...m, sistema_id: e.target.value }))}
                  >
                    <option value="">Sin sistema</option>
                    {sistemas.map((s) => <option key={s.id} value={s.id}>{s.icono ? `${s.icono} ` : ''}{s.nombre}</option>)}
                  </select>
                </Field>
              </div>
              <div className="span-8">
                <Field
                  label="Equipo"
                  hint={equiposCargando
                    ? 'Cargando equipos…'
                    : (modalEditar.sede_id ? 'Solo los equipos instalados en esa sede.' : 'Elige una sede para ver su parque instalado.')}
                >
                  <select
                    value={modalEditar.equipo_id} disabled={equiposCargando}
                    onChange={(e) => setModalEditar((m) => ({ ...m, equipo_id: e.target.value }))}
                  >
                    <option value="">Sin equipo</option>
                    {equipos.map((eq) => (
                      <option key={eq.id} value={eq.id}>
                        {eq.nombre}{eq.codigo ? ` · ${eq.codigo}` : ''}{eq.serie ? ` · s/n ${eq.serie}` : ''}
                      </option>
                    ))}
                    {/* El equipo que ya trae el ticket puede no estar en la lista
                        (otra sede, o dado de baja). Se muestra por su id en vez de
                        desaparecer en silencio y borrarlo al guardar. */}
                    {modalEditar.equipo_id && !equipos.some((eq) => String(eq.id) === String(modalEditar.equipo_id)) && (
                      <option value={modalEditar.equipo_id}>Equipo #{modalEditar.equipo_id} (fuera de esta lista)</option>
                    )}
                  </select>
                </Field>
              </div>
              <div className="span-4">
                <Field label="Prioridad">
                  <select value={modalEditar.prioridad} onChange={(e) => setModalEditar((m) => ({ ...m, prioridad: e.target.value }))}>
                    {Object.entries(PRIORIDADES).map(([id, p]) => <option key={id} value={id}>{p.label}</option>)}
                  </select>
                </Field>
              </div>
            </div>

            <Field
              label="Falla"
              hint="Máximo 200 caracteres: es el título que se lee en la bandeja."
              error={errorCampo === 'falla' ? 'La falla no puede quedar vacía.' : undefined}
            >
              <input
                type="text" value={modalEditar.falla} maxLength={200} placeholder="Qué falla, en una línea"
                onChange={(e) => setModalEditar((m) => ({ ...m, falla: e.target.value }))}
              />
            </Field>

            <Field label="Descripción" hint="El detalle: qué se ve, desde cuándo, qué ya se probó.">
              <textarea
                rows={4} value={modalEditar.descripcion} maxLength={4000}
                onChange={(e) => setModalEditar((m) => ({ ...m, descripcion: e.target.value }))}
              />
            </Field>
          </div>
        )}
      </Modal>

      {/* ── Técnico ───────────────────────────────────────────────────────── */}
      <Modal
        open={!!modalTecnico}
        title="Asignar técnico"
        onClose={guardando ? undefined : () => setModalTecnico(null)}
        footer={
          <>
            <Button onClick={() => setModalTecnico(null)} disabled={guardando}>Cancelar</Button>
            <Button variant="primary" onClick={enviarTecnico} disabled={guardando}>
              {guardando ? 'Guardando…' : 'Guardar'}
            </Button>
          </>
        }
      >
        {modalTecnico && ticket && (
          <div style={{ display: 'grid', gap: 10 }}>
            <p className="muted" style={{ margin: 0, fontSize: 12.5 }}>
              {ticket.numero} · ahora {ticket.tecnico ? <strong>{ticket.tecnico}</strong> : 'sin asignar'}
            </p>
            {paseOn && tecnicosCat.length > 0 && (
              <datalist id="inx-pase-tecnicos">
                {tecnicosCat.map(t => (
                  <option key={t.id} value={t.nombre}>
                    {[t.especialidad, t.disponible ? (t.abiertos ? `${t.abiertos} abiertos` : 'libre') : 'ocupado'].filter(Boolean).join(' · ')}
                  </option>
                ))}
              </datalist>
            )}
            {paseOn && tecnicosCat.length > 0 && (
              <p className="muted" style={{ fontSize: 12, margin: '0 0 8px' }}>
                🛡️ Libres ahora: {tecnicosCat.filter(t => t.disponible && !t.abiertos).map(t => t.nombre).join(', ') || 'ninguno'}.
              </p>
            )}
            <Field label="Técnico" hint="Déjalo en blanco para liberar la asignación sin cerrar la incidencia.">
              <input
                type="text" value={modalTecnico.tecnico} maxLength={120} placeholder="Nombre del técnico"
                list={paseOn && tecnicosCat.length ? 'inx-pase-tecnicos' : undefined}
                onChange={(e) => setModalTecnico((m) => ({ ...m, tecnico: e.target.value }))}
              />
            </Field>
            <Field label="Nota" hint="Opcional: por qué se reasigna, cuándo puede ir.">
              <input
                type="text" value={modalTecnico.nota} maxLength={1000}
                onChange={(e) => setModalTecnico((m) => ({ ...m, nota: e.target.value }))}
              />
            </Field>
          </div>
        )}
      </Modal>

      {/* ── Nota suelta ───────────────────────────────────────────────────── */}
      <Modal
        open={!!modalNota}
        title="Añadir nota a la bitácora"
        onClose={guardando ? undefined : () => setModalNota(null)}
        footer={
          <>
            <Button onClick={() => setModalNota(null)} disabled={guardando}>Cancelar</Button>
            <Button variant="primary" onClick={enviarNota} disabled={guardando}>
              {guardando ? 'Guardando…' : 'Añadir nota'}
            </Button>
          </>
        }
      >
        {modalNota && ticket && (
          <div style={{ display: 'grid', gap: 10 }}>
            <p className="muted" style={{ margin: 0, fontSize: 12.5 }}>
              La incidencia no cambia de estado: solo queda el apunte, firmado con tu usuario y la hora.
            </p>
            <Field
              label="Nota"
              hint="«El cliente no abrió el local», «falta el repuesto, llega el jueves»…"
              error={errorCampo === 'nota' ? 'Escribe la nota antes de guardarla.' : undefined}
            >
              <textarea
                rows={4} value={modalNota.nota} maxLength={2000}
                onChange={(e) => setModalNota((m) => ({ ...m, nota: e.target.value }))}
              />
            </Field>
          </div>
        )}
      </Modal>

      {/* ── Cierre ────────────────────────────────────────────────────────── */}
      <Modal
        open={!!modalCierre}
        width="lg"
        title={ticket ? `✅ Cerrar ${ticket.numero}` : 'Cerrar incidencia'}
        onClose={guardando ? undefined : () => setModalCierre(null)}
        footer={
          <>
            <Button onClick={() => setModalCierre(null)} disabled={guardando}>Cancelar</Button>
            <Button variant="primary" onClick={enviarCierre} disabled={guardando}>
              {guardando ? 'Cerrando…' : 'Cerrar incidencia'}
            </Button>
          </>
        }
      >
        {modalCierre && ticket && (
          <div style={{ display: 'grid', gap: 10 }}>
            <p style={{ margin: 0, fontSize: 12.5, color: VERDE, fontWeight: 600 }}>
              Se sella la fecha de cierre y la incidencia sale de las abiertas. La solución queda en el historial:
              es lo que se lee la próxima vez que el mismo equipo falle.
            </p>
            <Field
              label="Solución aplicada"
              hint={`Qué se hizo, con qué se cambió y qué quedó pendiente. Mínimo ${MIN_SOLUCION} caracteres.`}
              error={errorCampo === 'solucion' ? `Describe la solución (al menos ${MIN_SOLUCION} caracteres).` : undefined}
            >
              <textarea
                rows={5} value={modalCierre.solucion} maxLength={4000}
                placeholder="Se reemplazó la fuente de 12V del DVR y se reconectó el canal 3; grabación verificada 10 minutos."
                onChange={(e) => setModalCierre((m) => ({ ...m, solucion: e.target.value }))}
              />
            </Field>
            <Field label="Técnico que la resolvió" hint="Opcional. Si lo pones, queda también como técnico de la incidencia.">
              <input
                type="text" value={modalCierre.tecnico} maxLength={120} placeholder="Nombre del técnico"
                onChange={(e) => setModalCierre((m) => ({ ...m, tecnico: e.target.value }))}
              />
            </Field>
          </div>
        )}
      </Modal>

      {/* ── Reapertura ────────────────────────────────────────────────────── */}
      <Modal
        open={!!modalReabrir}
        title={ticket ? `↩️ Reabrir ${ticket.numero}` : 'Reabrir incidencia'}
        onClose={guardando ? undefined : () => setModalReabrir(null)}
        footer={
          <>
            <Button onClick={() => setModalReabrir(null)} disabled={guardando}>Cancelar</Button>
            <Button variant="primary" onClick={enviarReapertura} disabled={guardando}>
              {guardando ? 'Reabriendo…' : 'Reabrir'}
            </Button>
          </>
        }
      >
        {modalReabrir && ticket && (
          <div style={{ display: 'grid', gap: 10 }}>
            <p className="muted" style={{ margin: 0, fontSize: 12.5 }}>
              Se reabre la MISMA incidencia en vez de crear una nueva: así las visitas repetidas por la misma falla
              se ven juntas y se puede sustentar el cambio del equipo.
            </p>
            <Field
              label="Motivo de la reapertura"
              hint="Qué volvió a pasar y cuándo."
              error={errorCampo === 'motivo' ? 'Explica por qué se reabre.' : undefined}
            >
              <textarea
                rows={4} value={modalReabrir.motivo} maxLength={2000}
                placeholder="La cámara 3 volvió a perder señal el lunes por la tarde."
                onChange={(e) => setModalReabrir((m) => ({ ...m, motivo: e.target.value }))}
              />
            </Field>
            <Field label="Vuelve al estado">
              <select value={modalReabrir.estado} onChange={(e) => setModalReabrir((m) => ({ ...m, estado: e.target.value }))}>
                {ESTADOS.filter((e) => e.id !== ESTADO_CERRADO).map((e) => (
                  <option key={e.id} value={e.id}>{e.label}</option>
                ))}
              </select>
            </Field>
          </div>
        )}
      </Modal>

      {dialogEl}
    </section>
  );
}

export default InnomaxIncidenciasView;
