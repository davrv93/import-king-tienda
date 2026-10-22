// ═══════════════════════════════════════════════════════════════════════════
// APRENDIZAJE DEL BOT (Tienda → WhatsApp → Bot · Import King)
//
// Lo que el bot no entendió, analizado con Gemini, para que tú apruebes qué se aprende:
//   · Barra de resumen: no entendidos en 7 días, pendientes, aprobadas y mensajes sin respuesta.
//   · «Analizar ahora» corre un lote (los mismos casos que revisa la corrida nocturna).
//   · Cada caso: lo que dijo el cliente (enmascarado), qué hizo el bot y qué sugiere Gemini
//     (intención correcta, por qué, frases equivalentes editables, respuesta recomendada).
//     Aprobar / Editar / Descartar / «Probar ahora» (corre el motor en simulación; no envía nada).
//   · Los datos que faltan en la configuración (p. ej. el Yape) salen aparte, con el enlace para cargarlos.
//   · «Exportar para reentrenar»: lo aprobado en JSONL (e5) o como casos de prueba.
//
// Privacidad: la pantalla nunca ve un celular completo, un DNI ni una imagen; del cliente solo los 3 últimos
// dígitos. Lo aprobado con una intención de la lista pasa a una consulta EXACTA del texto normalizado.
//
// API (grupo admin botica/whatsapp): GET /bot/aprendizaje · POST …/analizar · PUT …/{id} · POST …/{id}/probar ·
// GET …/exportar?formato=entrenamiento|casos. Backend: App\Support\Botica\Bot\Aprendizaje. Docs: docs/APRENDIZAJE_BOT.md.
// ═══════════════════════════════════════════════════════════════════════════

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { apiFetch, asArray, Badge, Button, Field, Kpi, fetchApiBlob } from '../core/shared.jsx';
import '../styles/vistas/aprendizaje.css';

const BASE = '/botica/whatsapp/bot/aprendizaje';
export const MAX_FRASES = 6;

export const ETQ_TIPO = {
  frase_intencion: 'Frase nueva', alias_perfume: 'Apodo de perfume', dato_faltante: 'Dato que falta',
  respuesta_mala: 'Respuesta mala', sin_respuesta: 'Sin respuesta', regla_nueva: 'Regla nueva',
};
export const ETQ_SENAL = {
  derivacion: 'Derivó sin saber', desconocido: 'No lo entendió', reconduce: 'Lo desvió', repite: 'El cliente insistió', respuesta_repetida: 'Repitió su respuesta',
  embedding_difiere: 'El e5 opina distinto', baja_confianza: 'Poca seguridad', auditoria: 'Revisión por muestra', hueco: 'Sin respuesta',
  captura_sin_lectura: 'Captura sin leer', config: 'Falta un dato',
};
export const ETQ_ESTADO = { pendiente: 'Pendiente', aprobada: 'Aprobada', descartada: 'Descartada', aplicada: 'Aplicada' };
const TONO_ESTADO = { pendiente: 'warning', aprobada: 'success', descartada: 'neutral', aplicada: 'info' };
export const ETQ_CAUSA = {
  lid_sin_celular: 'Escribió con nombre de usuario (LID) y no se resolvió su celular',
  cola_descartado_piloto: 'La cola descartó la respuesta por el piloto', cola_descartado_apagado: 'La cola descartó la respuesta: WhatsApp apagado',
  cola_descartado: 'La cola descartó la respuesta', cola_error: 'Falló el envío', sin_fila: 'El bot no corrió con este mensaje', respuesta_no_encolada: 'El bot respondió y no llegó a la cola',
  captura_sin_lectura: 'La IA no pudo leer la captura', dato_faltante: 'Falta un dato en la configuración',
};

/** «…398, …201»: del cliente solo los 3 últimos dígitos. */
export const clientesTxt = (c) => asArray(c).join(', ');

/** Cuántos pasos para entender la fila: lo que el bot respondió, en una línea. */
export const corta = (t, n = 140) => { const s = String(t || '').replace(/\s+/g, ' ').trim(); return s.length > n ? `${s.slice(0, n - 1)}…` : s; };

/** Fecha corta local («21/10 03:20») desde «2026-10-21 03:20:00». */
export function fechaCorta(v) {
  if (!v) return '';
  const d = new Date(String(v).replace(' ', 'T'));
  if (Number.isNaN(d.getTime())) return String(v);
  return d.toLocaleString('es-PE', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });
}

/** Lo que se pinta en las tarjetas de resumen. */
export function kpisDe(r) {
  const n7 = r?.no_entendidos_7d || {};
  return [
    { k: 'no', title: 'No entendidos (7 días)', value: n7.pct == null ? '—' : `${String(n7.pct).replace('.', ',')} %`, detail: n7.de ? `${n7.n} de ${n7.de} respuestas` : 'Aún sin respuestas del bot', tone: n7.pct == null ? 'neutral' : n7.pct >= 10 ? 'danger' : n7.pct >= 4 ? 'warning' : 'success' },
    { k: 'pend', title: 'Pendientes', value: String(r?.pendientes ?? 0), detail: r?.turnos_analizados ? `${r.turnos_analizados} turnos revisados` : 'Nada revisado todavía', tone: (r?.pendientes ?? 0) > 0 ? 'warning' : 'neutral' },
    { k: 'apr', title: 'Aprobadas', value: String(r?.aprobadas ?? 0), detail: 'Lo que el bot ya aprendió', tone: (r?.aprobadas ?? 0) > 0 ? 'success' : 'neutral' },
    { k: 'sin', title: 'Sin respuesta', value: String(r?.sin_respuesta ?? 0), detail: 'Mensajes que nadie contestó', tone: (r?.sin_respuesta ?? 0) > 0 ? 'danger' : 'neutral' },
  ];
}

/** El borrador de edición de un caso a partir de su sugerencia. */
export const borradorDe = (c) => ({
  intencion: c?.sugerencia?.intencion || '',
  frases: asArray(c?.sugerencia?.frases).slice(0, MAX_FRASES),
  respuesta: c?.sugerencia?.respuesta || '',
});

/** ¿El borrador cambió respecto de lo que hay guardado? */
export function sucioDe(c, b) {
  const g = borradorDe(c);
  return g.intencion !== b.intencion || g.respuesta !== b.respuesta || JSON.stringify(g.frases) !== JSON.stringify(b.frases.map((f) => f.trim()).filter(Boolean));
}

/** Descarga un blob como archivo. */
function guardarArchivo(blob, nombre) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = nombre; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// ── Tarjeta del panel (dentro de la pestaña Bot) ─────────────────────────────
export default function BotAprendizaje({ aviso, dialog, Interruptor, abierta, onToggle, onIrA, encendido, onEncender }) {
  const [datos, setDatos] = useState(null);        // { items, total, pagina, paginas, resumen, intenciones }
  const [avisos, setAvisos] = useState([]);        // datos que faltan en la configuración
  const [error, setError] = useState('');
  const [filtro, setFiltro] = useState({ estado: 'pendiente', tipo: '', q: '' });
  const [busca, setBusca] = useState('');
  const [pagina, setPagina] = useState(1);
  const [cargando, setCargando] = useState(false);
  const [analizando, setAnalizando] = useState(false);
  const [cambiando, setCambiando] = useState(false);
  const yaCargo = useRef(false);

  const cargar = useCallback(async (pag = pagina, f = filtro) => {
    setCargando(true);
    try {
      const qs = new URLSearchParams({ pagina: String(pag), por_pagina: '10', sin_tipo: 'dato_faltante' });
      if (f.estado) qs.set('estado', f.estado);
      if (f.tipo) qs.set('tipo', f.tipo);
      if (f.q) qs.set('q', f.q);
      const [r, a] = await Promise.all([
        apiFetch(`${BASE}?${qs}`),
        apiFetch(`${BASE}?tipo=dato_faltante&estado=pendiente&por_pagina=10`),
      ]);
      setDatos(r);
      setAvisos(asArray(a?.items));
      setError('');
    } catch (e) {
      setError(e.message || 'No se pudo leer el aprendizaje.');
    } finally { setCargando(false); }
  }, [pagina, filtro]);

  useEffect(() => {
    if (!abierta) return;
    yaCargo.current = true;
    cargar(pagina, filtro);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [abierta, pagina, filtro]);

  const resumen = datos?.resumen;
  const intenciones = asArray(datos?.intenciones);

  const analizar = async () => {
    if (analizando) return;
    if (!encendido) {
      const ok = await dialog.confirm({
        title: '¿Encender el aprendizaje?',
        text: 'Para analizar, el bot manda a Gemini los mensajes de tus clientes que no entendió. Antes se les quitan celulares, DNI, RUC, cuentas, correos, enlaces ajenos y nombres; nunca se mandan imágenes. Puedes apagarlo cuando quieras.',
        confirmText: 'Encender y analizar',
      });
      if (!ok) return;
      const listo = await onEncender(true);
      if (!listo) return;
    }
    setAnalizando(true);
    try {
      const r = await apiFetch(`${BASE}/analizar`, { method: 'POST', body: { dias: 2, tope: 40 } });
      const x = r.resultado || {};
      if (x.aviso && !x.sugeridos && !x.nuevos) aviso(x.aviso, 'warning');
      else aviso(`Listo: ${x.nuevos || 0} casos nuevos, ${x.sugeridos || 0} sugerencias de Gemini${x.llamadas ? ` (${x.llamadas} ${x.llamadas === 1 ? 'llamada' : 'llamadas'})` : ''}.`, x.error ? 'warning' : 'success');
      setPagina(1);
      await cargar(1, filtro);
    } catch (e) {
      aviso(e.message || 'No se pudo analizar.', 'danger');
    } finally { setAnalizando(false); }
  };

  const exportar = async (formato) => {
    try {
      const { blob, filename } = await fetchApiBlob(`${BASE}/exportar?formato=${formato}`, `aprendizaje.${formato === 'casos' ? 'json' : 'jsonl'}`);
      guardarArchivo(blob, filename);
      aviso('Exportado. Lo exportado quedó como «aplicada».', 'success');
      cargar(pagina, filtro);
    } catch (e) {
      aviso(e.message || 'No hay nada para exportar.', /No hay nada/.test(e.message || '') ? 'warning' : 'danger');
    }
  };

  const alCambiar = (caso, resumenNuevo) => {
    setDatos((d) => d && ({ ...d, resumen: resumenNuevo || d.resumen, items: asArray(d.items).map((x) => (x.id === caso.id ? caso : x)) }));
    setAvisos((a) => a.map((x) => (x.id === caso.id ? caso : x)).filter((x) => x.estado === 'pendiente'));
  };

  const cambiarSwitch = async (v) => {
    setCambiando(true);
    try { await onEncender(v); } finally { setCambiando(false); }
  };

  const idCuerpo = 'bk-aprendizaje';
  const items = asArray(datos?.items);
  const vacio = datos && !cargando && !items.length;
  const hayFiltros = !!(filtro.tipo || filtro.q || filtro.estado !== 'pendiente');

  return (
    <article className={`bk-card${abierta ? ' abierta' : ''}`}>
      <button type="button" className="bk-card-cab" aria-expanded={abierta} aria-controls={idCuerpo} onClick={onToggle}>
        <span className="bk-flecha" aria-hidden="true" />
        <span className="bk-card-titulo">
          <b>Aprendizaje</b>
          <small className="muted">Lo que el bot no entendió, analizado con Gemini, para que apruebes qué aprende</small>
        </span>
        <span className="bk-card-marcas">
          <Badge type={encendido ? 'success' : 'neutral'}>{encendido ? 'Gemini encendido' : 'Gemini apagado'}</Badge>
          {resumen && resumen.pendientes > 0 && <Badge type="warning">{`${resumen.pendientes} por revisar`}</Badge>}
        </span>
      </button>

      {abierta && (
        <div className="bk-card-cuerpo apr" id={idCuerpo}>
          {error && <p className="bk-falta">{error}</p>}
          {!datos && !error && <p className="muted">Cargando…</p>}
          {datos?.disponible === false && <p className="bk-falta">El aprendizaje todavía no está instalado en esta instalación (falta la migración).</p>}

          {datos && (
            <>
              <Interruptor on={encendido} disabled={cambiando} onChange={cambiarSwitch} titulo="Aprendizaje (Gemini)">
                Cada noche (3:20 a. m., hora de Lima) el bot revisa lo que no entendió y se lo pide a Gemini. Se mandan los mensajes ya sin celulares, DNI, cuentas, correos ni nombres; nunca imágenes.
              </Interruptor>

              {resumen && resumen.clave === false && <p className="bk-falta">Falta la clave de Gemini (GEMINI_API_KEY) en el servidor: los casos se guardan pero no se pueden analizar.</p>}

              <div className="apr-kpis" role="group" aria-label="Resumen del aprendizaje">
                {kpisDe(resumen).map((k) => <Kpi key={k.k} title={k.title} value={k.value} detail={k.detail} tone={k.tone} />)}
              </div>

              <div className="apr-barra">
                <Button variant="primary" onClick={analizar} disabled={analizando}>{analizando ? 'Analizando…' : 'Analizar ahora'}</Button>
                <Button onClick={() => exportar('entrenamiento')} title="Frases aprobadas en JSONL, como bot-embed/data/entrenamiento.jsonl">Exportar para reentrenar</Button>
                <Button size="sm" onClick={() => exportar('casos')} title="Casos de prueba para tests/manual/bot_king_casos.json">Casos de prueba</Button>
                {resumen?.gemini && (
                  <span className="muted apr-uso">{`Gemini hoy: ${resumen.gemini.llamadas_hoy} de ${resumen.gemini.tope_dia} llamadas`}</span>
                )}
              </div>
              {resumen?.ultima && (
                <p className="muted apr-ultima">
                  {`Última corrida: ${fechaCorta(String(resumen.ultima.at || '').replace('T', ' ').slice(0, 19))} · ${resumen.ultima.nuevos ?? 0} casos nuevos · ${resumen.ultima.sugeridos ?? 0} sugerencias`}
                  {resumen.ultima.aviso ? ` · ${resumen.ultima.aviso}` : ''}
                </p>
              )}

              {avisos.length > 0 && (
                <section className="apr-avisos" aria-label="Datos que faltan en la configuración">
                  <b>Al bot le falta un dato</b>
                  <ul>
                    {avisos.map((a) => (
                      <li key={a.id}>
                        <span>
                          {a.dato?.cargado
                            ? <><b>{a.dato.etiqueta}</b> ya está cargado. {`Lo pidieron ${a.veces} ${a.veces === 1 ? 'vez' : 'veces'}.`}</>
                            : <>Los clientes piden <b>{a.dato?.etiqueta || 'un dato'}</b> y el bot no lo tiene ({a.veces} {a.veces === 1 ? 'vez' : 'veces'}).</>}
                        </span>
                        <span className="apr-avisos-acc">
                          {!a.dato?.cargado && a.dato?.seccion && <Button size="sm" variant="primary" onClick={() => onIrA(a.dato.seccion)}>{a.dato.seccion === 'pagos' ? 'Ir a Pagos' : 'Ir a la configuración'}</Button>}
                          <MarcarVisto caso={a} aviso={aviso} onCambio={alCambiar} etiqueta={a.dato?.cargado ? 'Listo' : 'Ya lo revisé'} />
                        </span>
                      </li>
                    ))}
                  </ul>
                </section>
              )}

              <form className="apr-filtros" onSubmit={(e) => { e.preventDefault(); setPagina(1); setFiltro((f) => ({ ...f, q: busca.trim() })); }}>
                <Field label="Estado">
                  <select value={filtro.estado} onChange={(e) => { setPagina(1); setFiltro((f) => ({ ...f, estado: e.target.value })); }}>
                    <option value="pendiente">Pendientes</option>
                    <option value="aprobada">Aprobadas</option>
                    <option value="aplicada">Aplicadas (exportadas)</option>
                    <option value="descartada">Descartadas</option>
                    <option value="">Todas</option>
                  </select>
                </Field>
                <Field label="Tipo">
                  <select value={filtro.tipo} onChange={(e) => { setPagina(1); setFiltro((f) => ({ ...f, tipo: e.target.value })); }}>
                    <option value="">Todos</option>
                    {Object.entries(ETQ_TIPO).filter(([k]) => k !== 'dato_faltante').map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                  </select>
                </Field>
                <Field label="Buscar en lo que dijeron">
                  <input type="search" value={busca} placeholder="p. ej. yape" onChange={(e) => setBusca(e.target.value)} maxLength={80} />
                </Field>
                <Button type="submit">Buscar</Button>
              </form>

              {cargando && !items.length && <p className="muted">Cargando…</p>}

              {vacio && (
                <div className="apr-vacio">
                  <b>{hayFiltros ? 'Ningún caso con esos filtros' : 'Todavía no hay nada que revisar'}</b>
                  <p className="muted">
                    {hayFiltros
                      ? 'Prueba con otro estado o tipo, o borra la búsqueda.'
                      : 'Aquí aparece lo que el bot no entendió: mensajes que cayeron en «no sé qué quiere», respuestas que no venían al caso, clientes que repitieron o dijeron «?», y mensajes que nadie contestó. Gemini propone la intención correcta y frases parecidas; tú apruebas o descartas.'}
                  </p>
                  {!hayFiltros && <p className="muted">Se llena solo cada noche cuando el aprendizaje está encendido, o toca <b>Analizar ahora</b> para revisar los últimos 2 días.</p>}
                </div>
              )}

              <ul className="apr-lista">
                {items.map((c) => (
                  <li key={c.id}><CasoCard caso={c} intenciones={intenciones} aviso={aviso} onCambio={alCambiar} /></li>
                ))}
              </ul>

              {datos.paginas > 1 && (
                <nav className="apr-pagina" aria-label="Páginas">
                  <Button size="sm" onClick={() => setPagina((p) => Math.max(1, p - 1))} disabled={pagina <= 1 || cargando}>Anterior</Button>
                  <span className="muted">{`Página ${datos.pagina} de ${datos.paginas} · ${datos.total} casos`}</span>
                  <Button size="sm" onClick={() => setPagina((p) => Math.min(datos.paginas, p + 1))} disabled={pagina >= datos.paginas || cargando}>Siguiente</Button>
                </nav>
              )}

              <p className="muted apr-ayuda">
                Aprobar una frase con una intención de la lista hace que el bot la reconozca desde ese momento, solo cuando el mensaje sea <b>exactamente</b> igual (sin tildes ni signos). No se aplica nada por parecido.
                Los apodos de perfume aprobados se suman al catálogo. Lo demás queda para el próximo reentrenamiento.
              </p>
            </>
          )}
        </div>
      )}
    </article>
  );
}

// ── «Ya lo revisé» para avisos y casos sin sugerencia que aplicar ─────────────
function MarcarVisto({ caso, aviso, onCambio, etiqueta = 'Ya lo revisé' }) {
  const [vivo, setVivo] = useState(false);
  const ir = async () => {
    setVivo(true);
    try {
      const r = await apiFetch(`${BASE}/${caso.id}`, { method: 'PUT', body: { estado: 'descartada' } });
      onCambio(r.caso, r.resumen);
    } catch (e) { aviso(e.message || 'No se pudo actualizar.', 'danger'); }
    finally { setVivo(false); }
  };
  return <Button size="sm" onClick={ir} disabled={vivo}>{vivo ? '…' : etiqueta}</Button>;
}

// ── Un caso ─────────────────────────────────────────────────────────────────
export function CasoCard({ caso, intenciones, aviso, onCambio }) {
  const [editando, setEditando] = useState(false);
  const [b, setB] = useState(() => borradorDe(caso));
  const [vivo, setVivo] = useState('');
  const [prueba, setPrueba] = useState(null);
  const sug = caso.sugerencia;
  const hizo = caso.lo_que_hizo || {};
  const mecanico = caso.tipo === 'sin_respuesta' || caso.tipo === 'dato_faltante';
  const cerrado = caso.estado !== 'pendiente';
  const sucio = editando && sucioDe(caso, b);

  const enviar = async (cuerpo, etiqueta) => {
    setVivo(etiqueta);
    try {
      const r = await apiFetch(`${BASE}/${caso.id}`, { method: 'PUT', body: cuerpo });
      onCambio(r.caso, r.resumen);
      setB(borradorDe(r.caso));
      return r.caso;
    } catch (e) {
      aviso(e.message || 'No se pudo guardar.', 'danger');
      return null;
    } finally { setVivo(''); }
  };

  const cuerpoEdicion = () => ({ intencion: b.intencion, frases: b.frases.map((f) => f.trim()).filter(Boolean), respuesta: b.respuesta.trim() });

  const aprobar = async () => {
    const r = await enviar({ estado: 'aprobada', ...(editando ? { sugerencia: cuerpoEdicion() } : {}) }, 'aprobar');
    if (!r) return;
    setEditando(false);
    aviso(r.aplicable
      ? 'Aprobada: desde ahora el bot reconoce esa frase exacta.'
      : r.tipo === 'alias_perfume' ? 'Aprobado: el apodo ya se entiende como ese perfume.' : 'Aprobada: queda para el próximo reentrenamiento (no se aplica sola).', 'success');
  };
  const guardar = async () => {
    const r = await enviar({ sugerencia: cuerpoEdicion() }, 'guardar');
    if (r) { setEditando(false); aviso('Cambios guardados.', 'success'); }
  };
  const descartar = async () => { if (await enviar({ estado: 'descartada' }, 'descartar')) aviso('Descartada.', 'success'); };
  const reabrir = async () => { if (await enviar({ estado: 'pendiente' }, 'reabrir')) aviso('Volvió a pendiente: el bot ya no usa esa frase.', 'success'); };

  const probar = async () => {
    setVivo('probar');
    try {
      const r = await apiFetch(`${BASE}/${caso.id}/probar`, { method: 'POST', body: {} });
      setPrueba(r);
    } catch (e) { aviso(e.message || 'No se pudo probar.', 'danger'); }
    finally { setVivo(''); }
  };

  const ponFrase = (i, v) => setB((x) => ({ ...x, frases: x.frases.map((f, k) => (k === i ? v : f)) }));
  const quitaFrase = (i) => setB((x) => ({ ...x, frases: x.frases.filter((_, k) => k !== i) }));
  const sumaFrase = () => setB((x) => (x.frases.length >= MAX_FRASES ? x : { ...x, frases: [...x.frases, ''] }));

  const nombreIntencion = (id) => id || '—';
  const opcionActual = intenciones.some((i) => i.id === b.intencion) || !b.intencion || b.intencion.startsWith('nueva:');

  return (
    <article className={`apr-caso apr-tipo-${caso.tipo}${cerrado ? ' cerrado' : ''}`} aria-label={`Caso ${caso.id}`}>
      <header className="apr-caso-cab">
        <span className="apr-etiquetas">
          <span className="apr-pill">{ETQ_TIPO[caso.tipo] || caso.tipo}</span>
          <Badge type="neutral">{ETQ_SENAL[caso.senal] || caso.senal}</Badge>
          <Badge type={TONO_ESTADO[caso.estado] || 'neutral'}>{ETQ_ESTADO[caso.estado] || caso.estado}</Badge>
        </span>
        <span className="muted apr-meta">
          {`${caso.veces} ${caso.veces === 1 ? 'vez' : 'veces'}`}
          {caso.clientes?.length ? ` · ${clientesTxt(caso.clientes)}` : ''}
          {caso.ultima_vez ? ` · ${fechaCorta(caso.ultima_vez)}` : ''}
        </span>
      </header>

      <blockquote className="apr-dijo"><small className="muted">El cliente dijo</small><q>{caso.texto}</q></blockquote>

      <dl className="apr-hizo">
        <dt>El bot</dt>
        <dd>
          {hizo.causa
            ? <>{ETQ_CAUSA[hizo.causa] || hizo.causa}{hizo.detalle && !sug?.motivo ? <small className="muted">{hizo.detalle}</small> : null}</>
            : <>
                <span className="apr-chips">
                  {hizo.intencion && <span className="apr-chip">{`Entendió: ${hizo.intencion}`}</span>}
                  {hizo.regla && <span className="apr-chip">{`Regla ${hizo.regla}`}</span>}
                  {hizo.plantilla && <span className="apr-chip">{hizo.plantilla}</span>}
                  {hizo.embedding?.intencion && <span className="apr-chip">{`e5: ${hizo.embedding.intencion}`}</span>}
                  {hizo.deriva && <span className="apr-chip">{`Derivó: ${hizo.deriva}`}</span>}
                </span>
                {hizo.respuesta ? <q className="apr-resp">{corta(hizo.respuesta, 220)}</q> : <small className="muted">No contestó</small>}
              </>}
        </dd>
      </dl>

      {caso.contexto?.length > 0 && (
        <details className="apr-ctx">
          <summary>{`Conversación antes (${caso.contexto.length})`}</summary>
          <ol>{caso.contexto.map((t, i) => <li key={i} className={t.de}><b>{t.de === 'bot' ? 'Bot' : 'Cliente'}</b> {t.texto}</li>)}</ol>
        </details>
      )}

      {/* Lo que sugiere Gemini */}
      {sug ? (
        <section className="apr-sug" aria-label="Lo que sugiere Gemini">
          <b>{mecanico ? 'Qué pasó' : 'Gemini sugiere'}</b>
          {sug.motivo && <p>{sug.motivo}</p>}
          {sug.bot_entendio === true && <p className="muted">Gemini cree que el bot sí acertó; revisa si vale la pena aprobarlo.</p>}

          {!mecanico && (
            <>
              <Field label="Intención correcta" hint={sug.intencion?.startsWith('nueva:') ? 'Es una intención que el bot aún no tiene: no se aplica sola, queda como caso de prueba.' : undefined}>
                {editando ? (
                  <select value={b.intencion} onChange={(e) => setB((x) => ({ ...x, intencion: e.target.value }))}>
                    <option value="">Elige una…</option>
                    {!opcionActual && <option value={b.intencion}>{b.intencion}</option>}
                    {b.intencion.startsWith('nueva:') && <option value={b.intencion}>{b.intencion}</option>}
                    {intenciones.map((i) => <option key={i.id} value={i.id}>{`${i.id} — ${i.glosa}`}</option>)}
                  </select>
                ) : <span className="apr-valor">{nombreIntencion(sug.intencion)}{sug.confianza != null ? <small className="muted">{` · seguridad ${Math.round(sug.confianza * 100)} %`}</small> : null}</span>}
              </Field>

              {sug.alias && <p className="apr-valor">{`Apodo: «${sug.alias.alias}» → ${sug.alias.producto}`}</p>}

              {(editando || sug.frases?.length > 0) && (
                <Field label={`Frases equivalentes (${(editando ? b.frases : sug.frases).length}/${MAX_FRASES})`} hint={editando ? 'Se entrenan y, si apruebas, el bot las reconoce cuando el mensaje sea idéntico. Sin números, correos ni nombres.' : undefined}>
                  {editando ? (
                    <div className="apr-frases">
                      {b.frases.map((f, i) => (
                        <div className="apr-frase" key={i}>
                          <input value={f} maxLength={120} aria-label={`Frase ${i + 1}`} onChange={(e) => ponFrase(i, e.target.value)} />
                          <Button size="sm" onClick={() => quitaFrase(i)} aria-label={`Quitar la frase ${i + 1}`}>Quitar</Button>
                        </div>
                      ))}
                      <Button size="sm" onClick={sumaFrase} disabled={b.frases.length >= MAX_FRASES}>+ Frase</Button>
                    </div>
                  ) : <ul className="apr-chips-lista">{sug.frases.map((f, i) => <li key={i}>{f}</li>)}</ul>}
                </Field>
              )}

              {(editando || sug.respuesta) && (
                <Field label="Respuesta recomendada" hint={editando ? 'Solo orienta: el bot no la usa sola. Debe llevar «mi king» y no puede traer cifras ni «pago confirmado».' : undefined}>
                  {editando
                    ? <textarea rows={3} maxLength={350} value={b.respuesta} onChange={(e) => setB((x) => ({ ...x, respuesta: e.target.value }))} />
                    : <q className="apr-resp">{sug.respuesta}</q>}
                </Field>
              )}
            </>
          )}
          {sug.descartes?.length > 0 && <small className="muted">{`Se descartó de la sugerencia: ${sug.descartes.join('; ')}.`}</small>}
          {caso.modelo && <small className="muted">{`Modelo: ${caso.modelo}`}</small>}
        </section>
      ) : (
        <p className="muted apr-sin">
          {caso.rechazo ? `Gemini no dio una sugerencia válida (${caso.rechazo}). ` : 'Aún sin analizar. '}
          {caso.intentos >= 3 ? 'Ya se reintentó 3 veces.' : 'Toca «Analizar ahora» para pedirla.'}
        </p>
      )}

      {prueba && <Prueba r={prueba} onCerrar={() => setPrueba(null)} />}

      <footer className="apr-acciones">
        {mecanico ? (
          cerrado ? <Button size="sm" onClick={reabrir} disabled={!!vivo}>Volver a pendiente</Button>
            : <Button size="sm" onClick={descartar} disabled={!!vivo}>{vivo === 'descartar' ? '…' : 'Ya lo revisé'}</Button>
        ) : cerrado ? (
          <>
            <Button size="sm" onClick={reabrir} disabled={!!vivo}>{vivo === 'reabrir' ? '…' : 'Volver a pendiente'}</Button>
            {caso.estado !== 'descartada' && <Button size="sm" variant="ghost" onClick={descartar} disabled={!!vivo}>Descartar</Button>}
            <Button size="sm" onClick={probar} disabled={!!vivo || !sug}>{vivo === 'probar' ? 'Probando…' : 'Probar ahora'}</Button>
            {caso.revisado_por && <small className="muted">{`Por ${caso.revisado_por}${caso.revisado_at ? ` · ${fechaCorta(caso.revisado_at)}` : ''}`}</small>}
          </>
        ) : (
          <>
            <Button size="sm" variant="primary" onClick={aprobar} disabled={!!vivo || !sug}>{vivo === 'aprobar' ? 'Aprobando…' : editando ? 'Guardar y aprobar' : 'Aprobar'}</Button>
            {editando
              ? <><Button size="sm" onClick={guardar} disabled={!!vivo || !sucio}>{vivo === 'guardar' ? '…' : 'Guardar'}</Button><Button size="sm" variant="ghost" onClick={() => { setEditando(false); setB(borradorDe(caso)); }} disabled={!!vivo}>Cancelar</Button></>
              : <Button size="sm" onClick={() => { setB(borradorDe(caso)); setEditando(true); }} disabled={!!vivo || !sug}>Editar</Button>}
            <Button size="sm" variant="ghost" onClick={descartar} disabled={!!vivo}>{vivo === 'descartar' ? '…' : 'Descartar'}</Button>
            <Button size="sm" onClick={probar} disabled={!!vivo || !sug}>{vivo === 'probar' ? 'Probando…' : 'Probar ahora'}</Button>
          </>
        )}
      </footer>
    </article>
  );
}

// ── Resultado de «Probar ahora» ─────────────────────────────────────────────
function Prueba({ r, onCerrar }) {
  if (!r?.probable) return <p className="apr-prueba muted">{r?.motivo || 'No se puede probar este caso.'}</p>;
  const bloque = (titulo, x) => (
    <div className="apr-prueba-col">
      <b>{titulo}</b>
      <small className="muted">{`Intención: ${x.intencion || '—'}${x.regla ? ` · regla ${x.regla}` : ''}${x.derivar ? ' · deriva a un asesor' : ''}`}</small>
      {asArray(x.respuestas).length ? asArray(x.respuestas).map((t, i) => <q key={i} className="apr-resp">{corta(t, 260)}</q>) : <small className="muted">No contesta nada.</small>}
    </div>
  );
  return (
    <section className="apr-prueba" aria-label="Resultado de la prueba">
      <header><b>{`Probado con «${corta(r.texto, 80)}»`}</b><Button size="sm" variant="ghost" onClick={onCerrar}>Cerrar</Button></header>
      <div className="apr-prueba-cols">
        {bloque('Ahora contesta', r.ahora)}
        {r.con_sugerencia ? bloque(`Si apruebas (${r.con_sugerencia.intencion_aprendida})`, r.con_sugerencia) : <div className="apr-prueba-col"><small className="muted">Esta sugerencia no se aplica sola (la intención no está entre las que el bot puede atender con una frase), así que no hay cambio que mostrar.</small></div>}
      </div>
      <small className="muted">Es una simulación: no envía nada a nadie ni deja rastro.</small>
    </section>
  );
}
