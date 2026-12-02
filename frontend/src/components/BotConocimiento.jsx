import React, { useEffect, useState } from 'react';
import { apiFetch, Button, Field, Badge, Modal } from '../core/shared.jsx';

const API = '/botica/whatsapp/bot/conocimiento';
const nuevaPregunta = () => ({ pregunta: '', variantes: [], respuesta: '', categoria: '', prioridad: 'normal', estado: 'borrador', adjunto: null });
const TIPOS = [['mensaje', 'Mensaje'], ['pregunta', 'Opciones numeradas'], ['captura', 'Capturar un dato'], ['condicion', 'Condición'], ['respuesta_conocimiento', 'Respuesta de la base'], ['ir_a_flujo', 'Otro flujo'], ['asesor', 'Asesor'], ['fin', 'Cierre']];
const textoMensaje = m => typeof m === 'string' ? m : m.texto;

export default function BotConocimiento({ aviso, dialog, Interruptor, abierta, onToggle, config, onConfig }) {
  const [datos, setDatos] = useState(null);
  const [tab, setTab] = useState('Documentos');
  const [ocupado, setOcupado] = useState(false);
  const [error, setError] = useState('');
  const [pregunta, setPregunta] = useState(null);
  const [csv, setCsv] = useState(null);
  const [flujo, setFlujo] = useState(null);
  const [documento, setDocumento] = useState(null);
  const [menu, setMenu] = useState([]);
  const [flujoPrueba, setFlujoPrueba] = useState(null);

  const cargar = async () => {
    const r = await apiFetch(API, { requireNetwork: true });
    setDatos(r); setMenu(r.menu || []); setError('');
  };
  useEffect(() => { if (abierta) cargar().catch(e => setError(e.message)); }, [abierta]);
  const hacer = async (accion, exito) => {
    setOcupado(true);
    try { const r = await accion(); if (r?.error) throw new Error(r.error); if (exito) aviso(exito, 'success'); await cargar(); return r; }
    catch (e) { aviso(e.message || 'No se pudo completar.', 'danger'); return null; }
    finally { setOcupado(false); }
  };
  const pedir = (ruta, method = 'POST', body = {}) => apiFetch(API + ruta, { method, body });
  const subir = async (ruta, archivo) => {
    if (!archivo) return null;
    const fd = new FormData(); fd.append('archivo', archivo);
    return hacer(() => pedir(ruta, 'POST', fd));
  };
  const borrar = async (ruta, titulo) => {
    if (await dialog.confirm({ title: titulo, text: 'Se dejará de usar en las respuestas del bot.', danger: true })) hacer(() => pedir(ruta, 'DELETE'), 'Eliminado.');
  };
  const editarFlujo = async clave => {
    const r = await hacer(() => apiFetch(`${API}/flujos/${clave}`, { requireNetwork: true }));
    if (r?.flujo) { setFlujo({ ...r.flujo.editable, clave, validacion: r.flujo.validacion }); setFlujoPrueba(null); }
  };
  const guardarFlujo = async () => {
    const r = await hacer(() => pedir(flujo.clave ? `/flujos/${flujo.clave}` : '/flujos', flujo.clave ? 'PUT' : 'POST', flujo), 'Borrador guardado.');
    if (r?.flujo) setFlujo({ ...r.flujo.editable, clave: r.flujo.clave, validacion: r.flujo.validacion });
    return r;
  };
  const cambiarNodo = (i, k, v) => setFlujo(f => ({ ...f, nodos: f.nodos.map((n, j) => i === j ? { ...n, [k]: v } : n) }));

  const borradores = (datos?.preguntas || []).filter(p => p.estado === 'borrador').length;
  const huecos = datos?.huecos?.length || 0;
  const porRevisar = borradores + huecos;
  const SUBS = [
    ['Documentos', datos?.documentos.length, false],
    ['Preguntas', datos?.preguntas.length, borradores > 0],
    ['Sin respuesta', huecos, huecos > 0],
    ['Flujos', datos?.flujos.length, false],
    ['Menú libre', null, false],
  ];

  return <article className={`bk-card${abierta ? ' abierta' : ''}`}>
    <button type="button" className="bk-card-cab" aria-expanded={abierta} aria-controls="bk-conocimiento" onClick={onToggle}>
      <span className="bk-flecha" aria-hidden="true" />
      <span className="bk-card-titulo"><b>Conocimiento</b><small className="muted">Documentos, preguntas, flujos y menú del negocio</small></span>
      <span className="bk-card-marcas">
        {porRevisar > 0 && <Badge type="warning">{`${porRevisar} por revisar`}</Badge>}
        <Badge type={config?.conocimiento ? 'success' : 'neutral'}>{config?.conocimiento ? 'Activo' : 'Apagado'}</Badge>
      </span>
    </button>
    {abierta && <div className="bk-card-cuerpo" id="bk-conocimiento">
      <div className="kc-config">
        <Interruptor on={!!config?.conocimiento} disabled={ocupado} titulo="Responder con mi conocimiento" onChange={v => hacer(() => onConfig({ conocimiento: v }))}>Apagado por defecto. Respeta las reglas, los silencios y los datos del catálogo.</Interruptor>
        <Field label="Respuesta desde los documentos"><select value={config?.conocimiento_modo || 'literal'} disabled={ocupado} onChange={e => hacer(() => onConfig({ conocimiento_modo: e.target.value }))}><option value="literal">Fragmento literal</option><option value="redactado">Redactada por IA, solo con los documentos</option></select></Field>
        <p className="muted kc-uso">La pregunta del cliente se enmascara antes de enviarla a la IA.{datos ? ` ${datos.uso.dia}/${datos.uso.tope_dia} consultas de documentos hoy; máximo ${datos.uso.tope_minuto} por minuto.` : ''} Para probar cómo responde, usa el simulador de la derecha.</p>
      </div>

      {error && <p className="kc-error" role="alert">{error} <Button size="sm" onClick={() => cargar().catch(e => setError(e.message))}>Reintentar</Button></p>}

      <nav className="kc-subtabs" aria-label="Conocimiento">
        {SUBS.map(([t, n, alerta]) => (
          <button type="button" key={t} className={`kc-subtab${tab === t ? ' on' : ''}${alerta ? ' alerta' : ''}`} aria-current={tab === t ? 'page' : undefined} onClick={() => setTab(t)}>
            {t}{n != null && n > 0 ? <span className="kc-subtab-n">{n}</span> : null}
          </button>
        ))}
      </nav>

      {!datos && !error && <p className="muted">Cargando conocimiento…</p>}

      {datos && tab === 'Documentos' && <>
        <label className={`kc-subir${ocupado ? ' off' : ''}`} onDragOver={e => e.preventDefault()} onDrop={e => { e.preventDefault(); if (!ocupado) subir('/documentos', e.dataTransfer.files?.[0]); }}>
          <span className="kc-subir-ico" aria-hidden="true">📄</span>
          <span className="kc-subir-txt"><b>Subir documento</b><small className="muted">Arrastra un PDF, Word .docx o texto (hasta 10 MB), o toca para elegirlo. Para .doc antiguo, guarda como .docx.</small></span>
          <input type="file" accept=".pdf,.docx,.txt" disabled={ocupado} onChange={async e => { const f = e.target.files[0]; e.target.value = ''; await subir('/documentos', f); }} />
        </label>
        {!datos.gemini && <p className="wv-nota">La IA no está configurada. Puedes cargar Word y texto; la lectura de PDF y las sugerencias requieren IA.</p>}
        {!datos.documentos.length ? (
          <div className="kc-vacio"><b>Sin documentos</b><p className="muted">Carga las políticas, horarios o instrucciones del negocio para que el bot pueda consultarlos.</p></div>
        ) : (
          <ul className="kc-lista">
            {datos.documentos.map(d => (
              <li className="kc-item" key={d.id}>
                <div className="kc-item-cab">
                  <b className="kc-item-titulo">{d.titulo}</b>
                  <Badge type={d.estado === 'listo' ? 'success' : d.estado === 'error' ? 'danger' : 'warning'}>{d.estado}</Badge>
                  {!d.activo && <Badge type="neutral">Apagado</Badge>}
                </div>
                <p className="kc-item-meta muted">{d.fragmentos} fragmentos · {d.nombre_original}{d.error ? ` · ${d.error}` : ''}</p>
                <div className="kc-item-acciones">
                  <Button size="sm" disabled={ocupado} onClick={async () => { const r = await hacer(() => apiFetch(`${API}/documentos/${d.id}`, { requireNetwork: true })); if (r) setDocumento(r.documento); }}>Ver texto</Button>
                  <Button size="sm" disabled={ocupado || d.estado !== 'listo' || !datos.gemini} onClick={async () => { const r = await hacer(() => pedir(`/documentos/${d.id}/sugerir`)); if (r) { aviso(`${r.creadas} preguntas creadas como borradores.`, 'success'); setTab('Preguntas'); } }}>Sugerir preguntas</Button>
                  {d.estado === 'error' && <Button size="sm" disabled={ocupado} onClick={() => hacer(() => pedir(`/documentos/${d.id}/reprocesar`))}>Reprocesar</Button>}
                  <span className="kc-spacer" />
                  <Button size="sm" disabled={ocupado} onClick={() => hacer(() => pedir(`/documentos/${d.id}`, 'PUT', { activo: !d.activo }))}>{d.activo ? 'Desactivar' : 'Activar'}</Button>
                  <Button size="sm" variant="ghost" disabled={ocupado} onClick={() => borrar(`/documentos/${d.id}`, '¿Eliminar documento?')}>Eliminar</Button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </>}

      {datos && tab === 'Preguntas' && <>
        <div className="kc-barra">
          <Button variant="primary" disabled={ocupado} onClick={() => setPregunta(nuevaPregunta())}>Nueva pregunta</Button>
          <Button disabled={ocupado} onClick={() => setCsv('')}>Pegar preguntas</Button>
          <label className={`kc-file${ocupado ? ' off' : ''}`}>Importar CSV<input type="file" accept=".csv,text/csv" disabled={ocupado} onChange={async e => { const f = e.target.files[0]; e.target.value = ''; const r = await subir('/importar', f); if (r) aviso('Importación terminada. Revisa los borradores.', 'success'); }} /></label>
        </div>
        {borradores > 0 && (
          <div className="kc-borradores">
            <span>{`${borradores} ${borradores === 1 ? 'pregunta en borrador' : 'preguntas en borrador'} por aprobar.`}</span>
            <Button size="sm" variant="primary" disabled={ocupado} onClick={async () => { if (await dialog.confirm({ title: '¿Aprobar todos los borradores?', text: 'El bot podrá usar estas respuestas cuando el conocimiento esté encendido.' })) hacer(() => pedir('/aprobar'), 'Borradores aprobados.'); }}>Aprobar todos</Button>
          </div>
        )}
        {!datos.preguntas.length ? (
          <div className="kc-vacio"><b>Sin preguntas</b><p className="muted">Agrega una pregunta o pide sugerencias de un documento.</p></div>
        ) : (
          <ul className="kc-lista">
            {datos.preguntas.map(p => (
              <li className="kc-item" key={p.id}>
                <div className="kc-item-cab">
                  <b className="kc-item-titulo">{p.pregunta}</b>
                  <Badge type={p.estado === 'activa' ? 'success' : p.estado === 'borrador' ? 'warning' : 'neutral'}>{p.estado}</Badge>
                </div>
                <p className="kc-item-texto">{p.respuesta}</p>
                {p.variantes?.length > 0 && <small className="muted kc-item-vars">{p.variantes.join(' · ')}</small>}
                <div className="kc-item-acciones">
                  <Button size="sm" disabled={ocupado} onClick={() => setPregunta(p)}>Editar</Button>
                  {p.estado !== 'activa' && <Button size="sm" disabled={ocupado} onClick={() => hacer(() => pedir(`/preguntas/${p.id}`, 'PUT', { estado: 'activa' }), 'Pregunta aprobada.')}>Aprobar</Button>}
                  <span className="kc-spacer" />
                  <Button size="sm" variant="ghost" disabled={ocupado} onClick={() => borrar(`/preguntas/${p.id}`, '¿Eliminar pregunta?')}>Eliminar</Button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </>}

      {datos && tab === 'Sin respuesta' && <>
        <p className="muted">Preguntas que el bot no pudo resolver. Los datos personales están ocultos. Reescribe la pregunta si contiene datos ocultos y prepara una respuesta para aprobar.</p>
        {!huecos ? (
          <div className="kc-vacio"><b>Todo respondido</b><p className="muted">No hay preguntas pendientes por ahora.</p></div>
        ) : (
          <ul className="kc-lista">
            {datos.huecos.map(c => (
              <li className="kc-item" key={c.id}>
                <b className="kc-item-titulo">{c.texto}</b>
                <p className="kc-item-meta muted">{c.motivo}</p>
                <div className="kc-item-acciones">
                  <Button size="sm" variant="primary" onClick={() => setPregunta({ ...nuevaPregunta(), pregunta: c.texto, caso_id: c.id })}>Responder</Button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </>}

      {datos && tab === 'Flujos' && <>
        <div className="kc-barra"><Button variant="primary" disabled={ocupado} onClick={() => { setFlujo({ titulo: '', disparadores: [], inicio: 'paso_1', nodos: [{ id: 'paso_1', tipo: 'pregunta', texto: '', opciones: [], guardar: 'preferencia' }] }); setFlujoPrueba(null); }}>Nuevo flujo</Button></div>
        {!datos.flujos.length ? (
          <div className="kc-vacio"><b>Sin flujos</b><p className="muted">Arma preguntas y opciones, captura datos y dirige al cliente al siguiente paso.</p></div>
        ) : (
          <ul className="kc-lista">
            {datos.flujos.map(f => (
              <li className="kc-item" key={f.clave}>
                <div className="kc-item-cab">
                  <b className="kc-item-titulo">{f.titulo}</b>
                  <Badge type={f.activo ? 'success' : 'neutral'}>{f.activo ? 'Publicado activo' : 'Apagado'}</Badge>
                </div>
                <p className="kc-item-meta muted">{f.nodos} pasos · versión {f.version}{f.con_borrador ? ' · cambios en borrador' : ''}</p>
                <div className="kc-item-acciones">
                  <Button size="sm" disabled={ocupado} onClick={() => editarFlujo(f.clave)}>Editar / Probar</Button>
                  <Button size="sm" disabled={ocupado || !f.publicado} onClick={() => hacer(() => pedir(`/flujos/${f.clave}/activo`, 'PUT', { activo: !f.activo }))}>{f.activo ? 'Apagar' : 'Activar'}</Button>
                  <span className="kc-spacer" />
                  <Button size="sm" variant="ghost" disabled={ocupado} onClick={() => borrar(`/flujos/${f.clave}`, '¿Eliminar flujo?')}>Eliminar</Button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </>}

      {datos && tab === 'Menú libre' && <>
        <p className="muted">Las opciones 1–5 permanecen fijas. Agrega hasta cuatro más (6–9). Si no agregas ninguna, se conserva la opción Evidencia existente.</p>
        {menu.map((x, i) => <fieldset className="bk-cuenta" key={i}><legend>Opción {i + 6}</legend>
          <Field label="Etiqueta"><input maxLength={24} value={x.etiqueta} onChange={e => setMenu(xs => xs.map((v, j) => i === j ? { ...v, etiqueta: e.target.value } : v))} /></Field>
          <Field label="Destino"><select value={x.tipo} onChange={e => setMenu(xs => xs.map((v, j) => i === j ? { ...v, tipo: e.target.value, destino: '' } : v))}>{[['flujo', 'Flujo'], ['pregunta', 'Pregunta'], ['documento', 'Documento'], ['evidencia', 'Guion de evidencia'], ['texto', 'Texto'], ['asesor', 'Asesor']].map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></Field>
          {['flujo', 'pregunta', 'documento'].includes(x.tipo) && <Field label="Elegir"><select value={x.destino} onChange={e => setMenu(xs => xs.map((v, j) => i === j ? { ...v, destino: e.target.value } : v))}><option value="">Selecciona…</option>{(x.tipo === 'flujo' ? datos.flujos.filter(f => f.activo && f.publicado) : x.tipo === 'pregunta' ? datos.preguntas.filter(p => p.estado === 'activa') : datos.documentos.filter(d => d.activo && d.estado === 'listo')).map(v => <option key={v.id || v.clave} value={v.id || v.clave}>{v.titulo || v.pregunta}</option>)}</select></Field>}
          {x.tipo === 'texto' && <Field label="Texto"><textarea rows={3} maxLength={1000} value={x.destino} onChange={e => setMenu(xs => xs.map((v, j) => i === j ? { ...v, destino: e.target.value } : v))} /></Field>}
          <Button size="sm" variant="ghost" onClick={() => setMenu(xs => xs.filter((_, j) => j !== i))}>Quitar opción</Button>
        </fieldset>)}
        <div className="kc-barra">
          <Button disabled={menu.length >= 4 || ocupado} onClick={() => setMenu(xs => [...xs, { etiqueta: '', tipo: 'texto', destino: '' }])}>Agregar opción</Button>
          <Button variant="primary" disabled={ocupado} onClick={() => hacer(() => pedir('/menu', 'PUT', { items: menu }), 'Menú guardado.')}>Guardar menú</Button>
        </div>
      </>}
    </div>}

    {documento && <Modal open title={documento.titulo} onClose={() => setDocumento(null)}><p className="kc-previa">{documento.vista_previa || 'Todavía no hay texto extraído.'}</p><p className="muted">{documento.texto_chars} caracteres extraídos. Se muestran los primeros 2000.</p></Modal>}
    {pregunta && <Modal open title={pregunta.id ? 'Editar pregunta' : 'Nueva pregunta'} onClose={() => !ocupado && setPregunta(null)}>
      <Field label="Pregunta"><input maxLength={300} value={pregunta.pregunta} onChange={e => setPregunta(p => ({ ...p, pregunta: e.target.value }))} /></Field>
      <Field label="Otras formas de preguntarlo (una por línea)"><textarea rows={3} value={pregunta.variantes.join('\n')} onChange={e => setPregunta(p => ({ ...p, variantes: e.target.value.split('\n') }))} /></Field>
      <Field label="Respuesta"><textarea rows={5} maxLength={1000} value={pregunta.respuesta} onChange={e => setPregunta(p => ({ ...p, respuesta: e.target.value }))} /></Field>
      <Field label="Foto o video opcional"><input type="file" accept="image/jpeg,image/png,image/webp,video/mp4" disabled={ocupado} onChange={async e => { const f = e.target.files[0]; e.target.value = ''; const r = await subir('/adjunto', f); if (r) setPregunta(p => ({ ...p, adjunto: r.adjunto })); }} /></Field>
      {pregunta.adjunto && <p>{pregunta.adjunto.nombre || 'Archivo adjunto'} <Button size="sm" variant="ghost" onClick={() => setPregunta(p => ({ ...p, adjunto: null }))}>Quitar</Button></p>}
      <Field label="Estado"><select value={pregunta.estado} onChange={e => setPregunta(p => ({ ...p, estado: e.target.value }))}><option value="borrador">Borrador</option><option value="activa">Aprobada</option><option value="inactiva">Inactiva</option></select></Field>
      <Button variant="primary" disabled={ocupado || !pregunta.pregunta.trim() || !pregunta.respuesta.trim()} onClick={async () => { const r = await hacer(() => pedir(pregunta.caso_id ? `/huecos/${pregunta.caso_id}/responder` : pregunta.id ? `/preguntas/${pregunta.id}` : '/preguntas', pregunta.id ? 'PUT' : 'POST', pregunta), 'Pregunta guardada.'); if (r) setPregunta(null); }}>Guardar</Button>
    </Modal>}
    {csv !== null && <Modal open title="Pegar preguntas" onClose={() => setCsv(null)}><p className="muted">Pega CSV con encabezados pregunta,respuesta,variantes, o líneas «pregunta | respuesta». Separa las variantes del CSV con ||. Todo se importa como borrador.</p><Field label="Contenido CSV"><textarea rows={10} value={csv} onChange={e => setCsv(e.target.value)} /></Field><Button variant="primary" disabled={ocupado || !csv.trim()} onClick={async () => { const r = await hacer(() => pedir('/importar', 'POST', { contenido: csv })); if (r) { aviso(`${r.creadas} preguntas importadas como borradores.${r.errores?.length ? ` ${r.errores.length} filas con errores: ${r.errores.slice(0, 3).map(e => `fila ${e.linea}: ${e.error}`).join('; ')}` : ''}`, r.errores?.length ? 'warning' : 'success'); if (!r.errores?.length) setCsv(null); } }}>Importar borradores</Button></Modal>}
    {flujo && <Modal open width="lg" title="Editar flujo" onClose={() => !ocupado && setFlujo(null)}>
      <Field label="Título"><input maxLength={80} value={flujo.titulo} onChange={e => setFlujo(f => ({ ...f, titulo: e.target.value }))} /></Field>
      <Field label="Frases que lo inician (una por línea)"><textarea rows={2} value={flujo.disparadores.map(x => typeof x === 'string' ? x : x.texto).join('\n')} onChange={e => setFlujo(f => ({ ...f, disparadores: e.target.value.split('\n') }))} /></Field>
      <Field label="Primer paso"><select value={flujo.inicio || ''} onChange={e => setFlujo(f => ({ ...f, inicio: e.target.value }))}><option value="">Selecciona…</option>{flujo.nodos.map(n => <option key={n.id}>{n.id}</option>)}</select></Field>
      {flujo.nodos.map((n, i) => <fieldset className="bk-cuenta" key={i}><legend>Paso {i + 1}</legend>
        <Field label="Identificador"><input maxLength={20} value={n.id} onChange={e => cambiarNodo(i, 'id', e.target.value)} /></Field>
        <Field label="Tipo"><select value={n.tipo} onChange={e => cambiarNodo(i, 'tipo', e.target.value)}>{TIPOS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></Field>
        {['mensaje', 'pregunta', 'captura', 'asesor', 'fin'].includes(n.tipo) && <Field label="Texto (puedes usar {nombre}, {ciudad} u otro dato capturado)"><textarea rows={3} maxLength={1000} value={n.texto || ''} onChange={e => cambiarNodo(i, 'texto', e.target.value)} /></Field>}
        {['captura', 'condicion'].includes(n.tipo) && <Field label="Nombre del dato"><input value={n.variable || ''} onChange={e => cambiarNodo(i, 'variable', e.target.value)} /></Field>}
        {n.tipo === 'captura' && <Field label="Validación"><select value={n.validar || 'texto'} onChange={e => cambiarNodo(i, 'validar', e.target.value)}>{[['texto', 'Texto'], ['numero', 'Número'], ['celular', 'Celular'], ['dni', 'DNI']].map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></Field>}
        {n.tipo === 'pregunta' && <><Field label="Guardar elección en"><input value={n.guardar || ''} onChange={e => cambiarNodo(i, 'guardar', e.target.value)} /></Field>{(n.opciones || []).map((o, j) => <div className="bk-campos" key={j}><Field label={`Opción ${j + 1}`}><input value={o.etiqueta} onChange={e => cambiarNodo(i, 'opciones', n.opciones.map((v, k) => k === j ? { ...v, etiqueta: e.target.value } : v))} /></Field><Destino nodos={flujo.nodos} label="Ir al paso" value={o.siguiente} onChange={v => cambiarNodo(i, 'opciones', n.opciones.map((o, k) => k === j ? { ...o, siguiente: v } : o))} /><Button size="sm" variant="ghost" onClick={() => cambiarNodo(i, 'opciones', n.opciones.filter((_, k) => k !== j))}>Quitar opción</Button></div>)}<Button size="sm" disabled={(n.opciones || []).length >= 9} onClick={() => cambiarNodo(i, 'opciones', [...(n.opciones || []), { etiqueta: '', siguiente: null }])}>Agregar opción</Button></>}
        {n.tipo === 'condicion' && <><Field label="Comparación"><select value={n.operador || 'igual'} onChange={e => cambiarNodo(i, 'operador', e.target.value)}><option value="igual">Es igual a</option><option value="contiene">Contiene</option><option value="mayor_igual">Es mayor o igual que</option></select></Field><Field label="Valor"><input value={n.valor || ''} onChange={e => cambiarNodo(i, 'valor', e.target.value)} /></Field><Destino nodos={flujo.nodos} label="Si se cumple" value={n.si} onChange={v => cambiarNodo(i, 'si', v)} /><Destino nodos={flujo.nodos} label="Si no se cumple" value={n.sino} onChange={v => cambiarNodo(i, 'sino', v)} /></>}
        {n.tipo === 'respuesta_conocimiento' && <><Field label="Fuente"><select value={n.fuente || 'pregunta'} onChange={e => cambiarNodo(i, 'fuente', e.target.value)}><option value="pregunta">Pregunta</option><option value="documento">Documento</option></select></Field><Field label="Respuesta"><select value={n.fuente_id || ''} onChange={e => cambiarNodo(i, 'fuente_id', Number(e.target.value))}><option value="">Selecciona…</option>{(n.fuente === 'documento' ? datos.documentos : datos.preguntas).map(x => <option key={x.id} value={x.id}>{x.pregunta || x.titulo}</option>)}</select></Field></>}
        {n.tipo === 'ir_a_flujo' && <Field label="Flujo"><select value={n.flujo || ''} onChange={e => cambiarNodo(i, 'flujo', e.target.value)}><option value="">Selecciona…</option>{datos.flujos.map(f => <option key={f.clave} value={f.clave}>{f.titulo}</option>)}</select></Field>}
        {n.tipo === 'asesor' && <><Field label="Derivación"><select value={n.modo || 'ofrecer'} onChange={e => cambiarNodo(i, 'modo', e.target.value)}><option value="ofrecer">Preguntar si quiere un asesor</option><option value="pasar">Pasar directamente</option></select></Field><Field label="Motivo"><input value={n.motivo || ''} onChange={e => cambiarNodo(i, 'motivo', e.target.value)} /></Field></>}
        {['mensaje', 'captura', 'respuesta_conocimiento'].includes(n.tipo) && <Destino nodos={flujo.nodos} label="Siguiente paso" value={n.siguiente} onChange={v => cambiarNodo(i, 'siguiente', v)} />}
        <Button size="sm" variant="ghost" onClick={() => setFlujo(f => ({ ...f, nodos: f.nodos.filter((_, j) => j !== i) }))}>Quitar paso</Button>
      </fieldset>)}
      <Button disabled={flujo.nodos.length >= 30} onClick={() => setFlujo(f => { let k = f.nodos.length + 1; while (f.nodos.some(n => n.id === `paso_${k}`)) k++; return { ...f, nodos: [...f.nodos, { id: `paso_${k}`, tipo: 'fin', texto: '' }] }; })}>Agregar paso</Button>
      {(flujo.validacion?.errores || []).map((e, i) => <p key={i} className="kc-error" role="alert">{e.texto || String(e)}</p>)}
      <div className="kc-barra">
        <Button disabled={ocupado || !flujo.titulo.trim()} onClick={guardarFlujo}>Guardar borrador</Button>
        <Button variant="primary" disabled={ocupado || !flujo.clave} onClick={async () => { const g = await guardarFlujo(); if (g) { const r = await hacer(() => pedir(`/flujos/${flujo.clave}/publicar`), 'Flujo publicado. Actívalo cuando esté listo.'); if (r) setFlujo(null); } }}>Publicar</Button>
        <Button disabled={ocupado || !flujo.clave} onClick={async () => { const r = await hacer(() => pedir(`/flujos/${flujo.clave}/probar`, 'POST', { definicion: flujo })); if (r) setFlujoPrueba(r); }}>Probar desde el inicio</Button>
      </div>
      {flujoPrueba && <section className="wv-panel"><b>Prueba del borrador · sin enviar mensajes</b>{flujoPrueba.mensajes.map((m, i) => <p key={i} className="kc-previa">{textoMensaje(m)}</p>)}{flujoPrueba.accion && <p>Asesor: {flujoPrueba.accion.motivo}</p>}{flujoPrueba.estado && <form onSubmit={async e => { e.preventDefault(); const fd = new FormData(e.currentTarget); const r = await hacer(() => pedir(`/flujos/${flujo.clave}/probar`, 'POST', { definicion: flujo, estado: flujoPrueba.estado, texto: fd.get('texto') })); if (r) setFlujoPrueba(r); }}><Field label="Tu respuesta"><input name="texto" maxLength={1000} required /></Field><Button type="submit" disabled={ocupado}>Continuar prueba</Button></form>}{flujoPrueba.fin && <p>Fin del recorrido.</p>}</section>}
    </Modal>}
  </article>;
}

function Destino({ nodos, label, value, onChange }) {
  return <Field label={label}><select value={value || ''} onChange={e => onChange(e.target.value || null)}><option value="">Fin del recorrido</option>{nodos.map(n => <option key={n.id} value={n.id}>{n.id}</option>)}</select></Field>;
}
