import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ReactFlow, Background, Controls, Handle, Position, applyNodeChanges } from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import * as Shared from '../../core/shared.jsx';
import {
  TIPOS_PASO, pasoVacio, resumenPaso, validarDefLocal, defAGrafo, limpiarReferencias,
  conectarSalida, fallosDelPaso, idOpcionLibre, ENCUESTA_MIN_OPCIONES, ENCUESTA_MAX_OPCIONES,
} from './flujoEsquema.js';
import {
  crearFlujo, actualizarFlujo, activarFlujo, pausarFlujo, probarDef,
  descargarJSON, leerJSONArchivo,
} from './flujosApi.js';
import { PanelPasoMenu } from './PanelPasoMenu.jsx';

/* ════════════════════════════════════════════════════════════════════════════
 * Constructor visual de flujos. La verdad son los `pasos`; nodos y flechas se
 * DERIVAN de ellos (defAGrafo). Las flechas nacen de dos formas:
 *  · al añadir un paso, el seleccionado (o el último) apunta al nuevo si le
 *    queda una salida libre;
 *  · arrastrando del punto de abajo de un paso al de arriba de otro, que llena
 *    su primera salida LIBRE. Nunca pisa un destino ya elegido: para cambiarlo
 *    está el panel. Así una flecha mal arrastrada no rompe el flujo callada.
 * ══════════════════════════════════════════════════════════════════════════ */

const tiposNodo = {
  paso: PasoNodo,
};

function PasoNodo({ data, selected }) {
  const p = data.paso;
  const t = TIPOS_PASO[p.tipo] || { icon: '❓', label: p.tipo };
  const n = data.fallos?.length || 0;
  return (
    <div className={`wfl-nodo${selected ? ' sel' : ''}${n ? ' err' : ''}`} title={n ? data.fallos.join('\n') : undefined}>
      <Handle type="target" position={Position.Top} />
      <div className="wfl-nodo-hd"><span aria-hidden="true">{t.icon}</span><b>{p.clave}</b></div>
      <div className="wfl-nodo-tipo">{t.label}{data.inicial ? ' · inicio' : ''}</div>
      <div className="wfl-nodo-tx">{resumenPaso(p)}</div>
      {!!n && <div className="wfl-nodo-aviso">⚠ {n === 1 ? 'Falta 1 dato' : `Faltan ${n} datos`} · tócalo para verlo</div>}
      {/* Derivar a persona / Tomar pedido cierran el flujo: sin asa de salida. */}
      {p.tipo !== 'humano' && p.tipo !== 'pedido' && <Handle type="source" position={Position.Bottom} />}
    </div>
  );
}

function claveNueva(pasos) {
  let n = pasos.length + 1;
  while (pasos.some(p => p.clave === `paso_${n}`)) n++;
  return `paso_${n}`;
}

export function FlujosBuilder({ flujo, onVolver, onGuardado, toast = () => {}, dialog }) {
  const [meta, setMeta] = useState(() => ({
    nombre: flujo?.nombre || '', descripcion: flujo?.descripcion || '', entrada: flujo?.entrada || '',
  }));
  const [pasos, setPasos] = useState(() => {
    try {
      const d = typeof flujo?.steps === 'string' ? JSON.parse(flujo.steps) : flujo?.steps;
      if (d && Array.isArray(d.pasos)) return d.pasos;
    } catch { /* definición corrupta: se empieza de cero */ }
    return [{ ...pasoVacio('mensaje', 'bienvenida'), texto: '¡Hola! ¿En qué te ayudo?' }];
  });
  const [inicio, setInicio] = useState(() => {
    try {
      const d = typeof flujo?.steps === 'string' ? JSON.parse(flujo.steps) : flujo?.steps;
      if (d?.inicio) return d.inicio;
    } catch { /* igual que arriba */ }
    return 'bienvenida';
  });
  const [nodes, setNodes] = useState([]);
  const [sel, setSel] = useState(null);
  const [guardando, setGuardando] = useState(false);
  const [vista, setVista] = useState(null);
  const archivoRef = useRef(null);
  const rfRef = useRef(null);
  const enfocarRef = useRef(null); // clave recién añadida: encuadrar cuando React Flow la mida

  const errores = useMemo(() => validarDefLocal({ inicio, pasos }), [inicio, pasos]);
  const fallosPorClave = useMemo(() => {
    const m = {};
    for (const p of pasos) m[p.clave] = fallosDelPaso(errores, p.clave);
    return m;
  }, [errores, pasos]);

  // Las flechas no dependen de dónde esté cada nodo: salen solo de los pasos.
  const edges = useMemo(() => defAGrafo({ inicio, pasos }).edges, [inicio, pasos]);

  // pasos → nodos. Se FUSIONA con los nodos que ya hay: cada nodo
  // conserva su posición y su `measured` (lo que React Flow midió). Rehacerlos
  // desde cero, como antes, dejaba a los nodos sin medir —ocultos y sin asas
  // para las flechas— y, al no tener posición previa, todo paso nuevo caía en
  // (0,0) encima del primero.
  useEffect(() => {
    setNodes((previos) => {
      const porId = new Map(previos.map(n => [n.id, n]));
      const pos = {};
      for (const n of previos) pos[n.id] = n.position;
      const g = defAGrafo({ inicio, pasos }, pos);
      return g.nodes.map((n) => {
        const antes = porId.get(n.id);
        return {
          ...antes, ...n,
          position: antes?.position || n.position,
          className: 'wfl-nodo-flujo',
          selected: n.id === sel,
          data: { ...n.data, fallos: fallosPorClave[n.id] || [] },
        };
      });
    });
  }, [pasos, inicio, sel, fallosPorClave]);

  const cambiarPasos = (nuevos) => setPasos(nuevos);

  const pasoSel = pasos.find(p => p.clave === sel) || null;

  const tocarPaso = (clave, parche) => {
    cambiarPasos(pasos.map(p => (p.clave === clave ? { ...p, ...parche } : p)));
  };

  // El paso nuevo cuelga del seleccionado (o del último): si a ese le queda
  // una salida libre, la flecha sale sola. Si no, el paso queda suelto y se
  // avisa, en vez de pisar un destino ya elegido.
  const agregarPaso = (tipo) => {
    const clave = claveNueva(pasos);
    const ancla = pasos.find(p => p.clave === sel) || pasos[pasos.length - 1];
    const conectado = conectarSalida(ancla, clave);
    const lista = [...pasos.map(p => (conectado && p.clave === ancla.clave ? conectado : p)), pasoVacio(tipo, clave)];
    cambiarPasos(lista);
    setSel(clave);
    enfocarRef.current = clave;
    if (ancla && !conectado) {
      toast(`«${clave}» quedó suelto: «${ancla.clave}» ya no tiene salidas libres. Conéctalo desde el panel o arrastrando una flecha.`, 'warning');
    }
  };

  const conectar = ({ source, target }) => {
    const origen = pasos.find(p => p.clave === source);
    if (!origen || source === target) return;
    const conectado = conectarSalida(origen, target, { crearOpcion: true });
    if (!conectado) {
      toast(origen.tipo === 'humano' || origen.tipo === 'pedido'
        ? `«${source}» cierra el flujo: no puede seguir a otro paso.`
        : `«${source}» ya no tiene salidas libres. Cambia sus destinos en el panel.`, 'warning');
      return;
    }
    tocarPaso(source, conectado);
    setSel(source);
  };

  const borrarPaso = async () => {
    if (!pasoSel) return;
    if (pasos.length <= 1) { toast('El flujo necesita al menos un paso.', 'warning'); return; }
    const ok = dialog ? await dialog.confirm({
      title: `¿Borrar «${pasoSel.clave}»?`,
      text: 'Los destinos que apuntaban a este paso quedarán vacíos y habrá que reasignarlos.',
      confirmText: 'Sí, borrar', danger: true,
    }) : true;
    if (!ok) return;
    const validas = new Set(pasos.map(p => p.clave).filter(c => c !== pasoSel.clave));
    const resto = limpiarReferencias(pasos.filter(p => p.clave !== pasoSel.clave), validas);
    cambiarPasos(resto);
    if (inicio === pasoSel.clave) setInicio(resto[0]?.clave || '');
    setSel(null);
  };

  const defActual = () => ({ inicio, pasos });

  const guardar = async () => {
    if (!meta.nombre.trim()) { toast('Ponle un nombre al flujo.', 'warning'); return; }
    if (!meta.entrada.trim()) { toast('Ponle la palabra que lo dispara (entrada).', 'warning'); return; }
    if (errores.length) {
      const texto = `Hay ${errores.length} problema(s):\n· ${errores.slice(0, 6).join('\n· ')}${errores.length > 6 ? '\n· …' : ''}`;
      if (dialog) await dialog.alert({ icon: '⚠️', title: 'El flujo no está listo', text: texto });
      else toast(errores[0], 'warning');
      return;
    }
    setGuardando(true);
    try {
      const datos = { nombre: meta.nombre.trim(), descripcion: meta.descripcion.trim(), entrada: meta.entrada.trim(), def: defActual() };
      const guardado = flujo?.id ? await actualizarFlujo(flujo.id, datos) : await crearFlujo(datos);
      toast(flujo?.id ? 'Flujo guardado.' : 'Flujo creado en borrador.', 'success');
      onGuardado?.(guardado);
    } catch (e) { toast(e.message || 'No se pudo guardar.', 'error'); }
    finally { setGuardando(false); }
  };

  const probar = async () => {
    if (errores.length) { toast('Corrige los problemas antes de probar.', 'warning'); return; }
    try { setVista(await probarDef(defActual())); }
    catch (e) { toast(e.message || 'No se pudo probar.', 'error'); }
  };

  const cambiarEstado = async (activar) => {
    if (!flujo?.id) { toast('Guarda el flujo antes de activarlo.', 'warning'); return; }
    const accion = activar ? activarFlujo : pausarFlujo;
    if (activar) {
      const ok = dialog ? await dialog.confirm({
        title: `¿Activar «${flujo.nombre}»?`,
        text: 'evolution-go empezará a responder con este flujo a quien escriba la entrada. El webhook informativo sigue llegando igual.',
        confirmText: 'Sí, activar',
      }) : true;
      if (!ok) return;
    }
    try {
      const actualizado = await accion(flujo.id);
      toast(activar ? 'Flujo activo.' : 'Flujo pausado.', 'success');
      onGuardado?.(actualizado);
    } catch (e) { toast(e.message || 'No se pudo cambiar el estado.', 'error'); }
  };

  const exportar = () => descargarJSON(meta.nombre || 'flujo', { nombre: meta.nombre, descripcion: meta.descripcion, entrada: meta.entrada, def: defActual() });

  const importar = async (archivo) => {
    try {
      const obj = await leerJSONArchivo(archivo);
      const def = obj.def || obj;
      const fallos = validarDefLocal(def);
      if (fallos.length) {
        if (dialog) await dialog.alert({ icon: '⚠️', title: 'Ese archivo no es un flujo válido', text: fallos.slice(0, 6).join('\n') });
        else toast(fallos[0], 'error');
        return;
      }
      setNodes([]); // otro flujo: se vuelve a dibujar desde layoutFlujo, sin heredar posiciones
      setPasos(def.pasos);
      setInicio(def.inicio);
      if (obj.nombre) setMeta(m => ({ ...m, nombre: obj.nombre, descripcion: obj.descripcion || '', entrada: obj.entrada || m.entrada }));
      setSel(null);
      toast('Flujo importado. Revísalo y guárdalo.', 'success');
    } catch (e) { toast(e.message, 'error'); }
    finally { if (archivoRef.current) archivoRef.current.value = ''; }
  };

  const claves = pasos.map(p => p.clave);

  return (
    <div className="wfl-builder">
      <div className="wfl-barra">
        <Shared.Button size="sm" onClick={onVolver}>← Volver</Shared.Button>
        <strong>{flujo?.id ? meta.nombre || 'Editar flujo' : 'Nuevo flujo'}</strong>
        {flujo?.estado && <Shared.Badge type={flujo.estado === 'activo' ? 'ok' : 'neutral'}>{flujo.estado}</Shared.Badge>}
        <span className="sp" />
        <Shared.Button size="sm" onClick={exportar}>Exportar</Shared.Button>
        <Shared.Button size="sm" onClick={() => archivoRef.current?.click()}>Importar</Shared.Button>
        <input ref={archivoRef} type="file" accept="application/json,.json" hidden aria-label="Importar flujo desde JSON"
          onChange={e => { const f = e.target.files?.[0]; if (f) importar(f); }} />
        <Shared.Button size="sm" onClick={probar}>Probar</Shared.Button>
        {flujo?.id && (flujo.estado === 'activo'
          ? <Shared.Button size="sm" onClick={() => cambiarEstado(false)}>Pausar</Shared.Button>
          : <Shared.Button size="sm" variant="primary" onClick={() => cambiarEstado(true)}>Activar</Shared.Button>)}
        <Shared.Button size="sm" variant="primary" onClick={guardar} disabled={guardando}>{guardando ? 'Guardando…' : 'Guardar'}</Shared.Button>
      </div>

      <div className="wfl-meta">
        <Shared.Field label="Nombre"><input value={meta.nombre} onChange={e => setMeta({ ...meta, nombre: e.target.value })} placeholder="Encuesta de atención" /></Shared.Field>
        <Shared.Field label="Entrada" hint="La palabra que lo dispara."><input value={meta.entrada} onChange={e => setMeta({ ...meta, entrada: e.target.value.toLowerCase() })} placeholder="hola" /></Shared.Field>
        <Shared.Field label="Paso inicial">
          <select value={inicio} onChange={e => setInicio(e.target.value)}>
            {claves.map(c => <option key={c} value={c}>{c}</option>)}
          </select>
        </Shared.Field>
      </div>

      <div className="wfl-agregar" role="toolbar" aria-label="Agregar paso">
        <span>Añadir:</span>
        {Object.entries(TIPOS_PASO).map(([tipo, t]) => (
          <Shared.Button key={tipo} size="sm" onClick={() => agregarPaso(tipo)} title={t.label}>{t.icon} {t.label}</Shared.Button>
        ))}
      </div>

      <div className="wfl-cuerpo">
        <div className="wfl-lienzo" aria-label="Lienzo del flujo">
          <ReactFlow nodes={nodes} edges={edges} nodeTypes={tiposNodo}
            onNodesChange={(cambios) => {
              // Todo cambio pasa por applyNodeChanges —sobre todo 'dimensions':
              // sin él el nodo nunca queda medido y React Flow no dibuja sus
              // flechas. Altas y bajas mandan los pasos; la selección, `sel`.
              const utiles = cambios.filter(c => c.type === 'position' || c.type === 'dimensions');
              if (utiles.length) setNodes(nds => applyNodeChanges(utiles, nds));
              const nuevo = enfocarRef.current;
              if (nuevo && cambios.some(c => c.type === 'dimensions' && c.id === nuevo)) {
                enfocarRef.current = null;
                requestAnimationFrame(() => rfRef.current?.fitView({ padding: 0.25, maxZoom: 1, duration: 250 }));
              }
            }}
            onConnect={conectar}
            isValidConnection={(c) => c.source !== c.target}
            onInit={(rf) => { rfRef.current = rf; }}
            onNodeClick={(_, n) => setSel(n.id)}
            onPaneClick={() => setSel(null)}
            onNodesDelete={(borrados) => {
              const ids = new Set(borrados.map(n => n.id));
              if (!ids.size) return;
              const resto = limpiarReferencias(pasos.filter(p => !ids.has(p.clave)), new Set(pasos.map(p => p.clave).filter(c => !ids.has(c))));
              if (!resto.length) { toast('El flujo necesita al menos un paso.', 'warning'); return; }
              cambiarPasos(resto);
              if (ids.has(inicio)) setInicio(resto[0].clave);
              if (ids.has(sel)) setSel(null);
            }}
            defaultMarkerColor="var(--text-2)"
            fitView fitViewOptions={{ padding: 0.25, maxZoom: 1 }} minZoom={0.4} maxZoom={1.5} proOptions={{ hideAttribution: false }}>
            <Background gap={18} size={1} />
            <Controls showInteractive={false} />
          </ReactFlow>
        </div>

        <aside className="wfl-panel" aria-label="Propiedades del paso">
          {!pasoSel ? (
            <p className="wa2-linea">Toca un paso del lienzo para editarlo. Para unir dos pasos, arrastra desde el punto de abajo de uno hasta el de arriba del otro, o elige el destino aquí.</p>
          ) : (
            <PanelPaso key={pasoSel.clave} paso={pasoSel} claves={claves} fallos={fallosPorClave[pasoSel.clave] || []}
              onCambio={(parche) => tocarPaso(pasoSel.clave, parche)} onBorrar={borrarPaso} esInicio={inicio === pasoSel.clave}
              onHacerInicio={() => setInicio(pasoSel.clave)} />
          )}
        </aside>
      </div>

      <Shared.Modal open={!!vista} title="Vista previa (sin enviar nada)" onClose={() => setVista(null)}
        footer={<Shared.Button variant="primary" onClick={() => setVista(null)}>Entendido</Shared.Button>}>
        <ol className="wfl-vista">
          {(vista || []).map(v => (
            <li key={v.clave}><b>{v.clave}</b> <span className="wfl-vista-tipo">{TIPOS_PASO[v.tipo]?.label || v.tipo}</span><br />{v.resumen}</li>
          ))}
        </ol>
      </Shared.Modal>
    </div>
  );
}

function Destino({ valor, claves, propio, onCambio, etiqueta }) {
  return (
    <Shared.Field label={etiqueta}>
      <select value={valor || ''} onChange={e => onCambio(e.target.value)}>
        <option value="">— termina aquí —</option>
        {claves.filter(c => c !== propio).map(c => <option key={c} value={c}>{c}</option>)}
      </select>
    </Shared.Field>
  );
}

function PanelPaso({ paso, claves, fallos, onCambio, onBorrar, esInicio, onHacerInicio }) {
  const t = TIPOS_PASO[paso.tipo];
  return (
    <div className="wfl-form">
      <div className="wfl-form-hd"><span aria-hidden="true">{t.icon}</span><b>{paso.clave}</b><span className="wfl-form-tipo">{t.label}</span></div>
      {!!fallos.length && (
        <div className="wa2-note bad" role="alert">
          <b>Para guardar, completa esto:</b>
          <ul className="wfl-fallos">{fallos.map(f => <li key={f}>{f}</li>)}</ul>
        </div>
      )}
      {(paso.tipo === 'mensaje' || paso.tipo === 'botones' || paso.tipo === 'lista') && (
        <>
          <Shared.Field label="Texto"><textarea value={paso.texto || ''} onChange={e => onCambio({ texto: e.target.value })} rows={3} /></Shared.Field>
          <Shared.Field label="Icono (opcional)"><input value={paso.icono || ''} onChange={e => onCambio({ icono: e.target.value })} placeholder="🏪" maxLength={8} /></Shared.Field>
          {(paso.tipo === 'botones' || paso.tipo === 'lista') && (
            <>
              <Shared.Field label="Título"><input value={paso.titulo || ''} onChange={e => onCambio({ titulo: e.target.value })} /></Shared.Field>
              <Shared.Field label="Pie"><input value={paso.pie || ''} onChange={e => onCambio({ pie: e.target.value })} /></Shared.Field>
              <Shared.Field label="Respaldo en texto" hint="Lo que se manda si el teléfono no muestra botones/lista."><textarea value={paso.respaldo || ''} onChange={e => onCambio({ respaldo: e.target.value })} rows={2} /></Shared.Field>
            </>
          )}
        </>
      )}
      {paso.tipo === 'botones' && (
        <div className="wfl-sub">
          <b>Botones (máx. 3)</b>
          {(paso.botones || []).map((o, i) => (
            <div key={i} className="wfl-fila">
              <input value={o.etiqueta} aria-label={`Etiqueta botón ${i + 1}`} onChange={e => onCambio({ botones: paso.botones.map((x, j) => (j === i ? { ...x, etiqueta: e.target.value } : x)) })} />
              <input value={o.id} aria-label={`Id botón ${i + 1}`} onChange={e => onCambio({ botones: paso.botones.map((x, j) => (j === i ? { ...x, id: e.target.value } : x)) })} />
              <select value={o.ir_a || ''} aria-label={`Destino botón ${i + 1}`} onChange={e => onCambio({ botones: paso.botones.map((x, j) => (j === i ? { ...x, ir_a: e.target.value } : x)) })}>
                <option value="">— destino —</option>
                {claves.filter(c => c !== paso.clave).map(c => <option key={c} value={c}>{c}</option>)}
              </select>
              <button type="button" className="wfl-x" aria-label={`Quitar botón ${i + 1}`} onClick={() => onCambio({ botones: paso.botones.filter((_, j) => j !== i) })}>✕</button>
            </div>
          ))}
          {(paso.botones || []).length < 3 && (
            <Shared.Button size="sm" onClick={() => onCambio({ botones: [...(paso.botones || []), { id: `op${(paso.botones || []).length + 1}`, etiqueta: 'Opción', ir_a: '' }] })}>+ Botón</Shared.Button>
          )}
        </div>
      )}
      {paso.tipo === 'lista' && (
        <div className="wfl-sub">
          <Shared.Field label="Texto del botón que abre la lista"><input value={paso.texto_boton || ''} onChange={e => onCambio({ texto_boton: e.target.value })} placeholder="Ver opciones" /></Shared.Field>
          <b>Secciones y filas</b>
          {(paso.secciones || []).map((s, si) => (
            <div key={si} className="wfl-seccion">
              <input value={s.titulo || ''} aria-label={`Título sección ${si + 1}`} placeholder="Título de sección" onChange={e => onCambio({ secciones: paso.secciones.map((x, j) => (j === si ? { ...x, titulo: e.target.value } : x)) })} />
              {(s.filas || []).map((f, fi) => (
                <div key={fi} className="wfl-fila">
                  <input value={f.titulo} aria-label="Título fila" onChange={e => onCambio({ secciones: paso.secciones.map((x, j) => (j === si ? { ...x, filas: x.filas.map((y, k) => (k === fi ? { ...y, titulo: e.target.value } : y)) } : x)) })} />
                  <input value={f.descripcion || ''} aria-label="Descripción fila" placeholder="Detalle" onChange={e => onCambio({ secciones: paso.secciones.map((x, j) => (j === si ? { ...x, filas: x.filas.map((y, k) => (k === fi ? { ...y, descripcion: e.target.value } : y)) } : x)) })} />
                  <select value={f.ir_a || ''} aria-label="Destino fila" onChange={e => onCambio({ secciones: paso.secciones.map((x, j) => (j === si ? { ...x, filas: x.filas.map((y, k) => (k === fi ? { ...y, ir_a: e.target.value } : y)) } : x)) })}>
                    <option value="">— destino —</option>
                    {claves.filter(c => c !== paso.clave).map(c => <option key={c} value={c}>{c}</option>)}
                  </select>
                </div>
              ))}
              <Shared.Button size="sm" onClick={() => onCambio({ secciones: paso.secciones.map((x, j) => (j === si ? { ...x, filas: [...(x.filas || []), { id: `fila${(x.filas || []).length + 1}`, titulo: 'Opción', descripcion: '', ir_a: '' }] } : x)) })}>+ Fila</Shared.Button>
            </div>
          ))}
          <Shared.Button size="sm" onClick={() => onCambio({ secciones: [...(paso.secciones || []), { titulo: '', filas: [] }] })}>+ Sección</Shared.Button>
        </div>
      )}
      {paso.tipo === 'encuesta' && <PanelEncuesta paso={paso} claves={claves} onCambio={onCambio} />}
      {paso.tipo === 'espera' && (
        <>
          <Shared.Field label="Guardar en variable"><input value={paso.variable || ''} onChange={e => onCambio({ variable: e.target.value })} /></Shared.Field>
          <Shared.Field label="Debe ser">
            <select value={paso.validacion || 'texto'} onChange={e => onCambio({ validacion: e.target.value })}>
              <option value="texto">Texto libre</option>
              <option value="numero">Número</option>
              <option value="fecha">Fecha</option>
              <option value="si_no">Sí / No</option>
            </select>
          </Shared.Field>
          <Shared.Field label="Reintentos" hint="Veces que se le vuelve a pedir antes de abandonar."><input type="number" min={1} max={5} value={paso.reintentos ?? 2} onChange={e => onCambio({ reintentos: Number(e.target.value) })} /></Shared.Field>
          <Shared.Field label="Qué decir si no se entiende"><input value={paso.mensaje_error || ''} onChange={e => onCambio({ mensaje_error: e.target.value })} placeholder="No te entendí. ¿Me lo dices de nuevo?" /></Shared.Field>
          <Destino valor={paso.siguiente} claves={claves} propio={paso.clave} onCambio={(v) => onCambio({ siguiente: v })} etiqueta="Después ir a" />
        </>
      )}
      {paso.tipo === 'mensaje' && (
        <Destino valor={paso.siguiente} claves={claves} propio={paso.clave} onCambio={(v) => onCambio({ siguiente: v })} etiqueta="Después ir a" />
      )}
      {paso.tipo === 'condicion' && (
        <div className="wfl-sub">
          <b>Reglas (la primera que coincida manda)</b>
          {(paso.reglas || []).map((r, i) => (
            <div key={i} className="wfl-fila">
              <input value={r.variable} aria-label="Variable" placeholder="variable" onChange={e => onCambio({ reglas: paso.reglas.map((x, j) => (j === i ? { ...x, variable: e.target.value } : x)) })} />
              <input value={r.es} aria-label="Valor" placeholder="valor" onChange={e => onCambio({ reglas: paso.reglas.map((x, j) => (j === i ? { ...x, es: e.target.value } : x)) })} />
              <select value={r.ir_a || ''} aria-label="Destino regla" onChange={e => onCambio({ reglas: paso.reglas.map((x, j) => (j === i ? { ...x, ir_a: e.target.value } : x)) })}>
                <option value="">— destino —</option>
                {claves.filter(c => c !== paso.clave).map(c => <option key={c} value={c}>{c}</option>)}
              </select>
              <button type="button" className="wfl-x" aria-label={`Quitar regla ${i + 1}`} onClick={() => onCambio({ reglas: paso.reglas.filter((_, j) => j !== i) })}>✕</button>
            </div>
          ))}
          <Shared.Button size="sm" onClick={() => onCambio({ reglas: [...(paso.reglas || []), { variable: '', es: '', ir_a: '' }] })}>+ Regla</Shared.Button>
          <Destino valor={paso.defecto} claves={claves} propio={paso.clave} onCambio={(v) => onCambio({ defecto: v })} etiqueta="Si ninguna coincide" />
        </div>
      )}
      {paso.tipo === 'ia_gemini' && (
        <>
          <Shared.Field label="Sistema (rol de la IA)" hint="Opcional. Tono y reglas."><textarea value={paso.prompt_sistema || ''} onChange={e => onCambio({ prompt_sistema: e.target.value })} rows={2} /></Shared.Field>
          <Shared.Field label="Pregunta" hint="Puedes usar {{variables}} del flujo."><textarea value={paso.prompt || ''} onChange={e => onCambio({ prompt: e.target.value })} rows={3} /></Shared.Field>
          <Shared.Field label="Guardar respuesta en"><input value={paso.variable_salida || ''} onChange={e => onCambio({ variable_salida: e.target.value })} placeholder="resumen" /></Shared.Field>
          <Shared.Field label="Máx. tokens (0 = 500)"><input type="number" min={0} max={4000} value={paso.max_tokens ?? 0} onChange={e => onCambio({ max_tokens: Number(e.target.value) })} /></Shared.Field>
          <Destino valor={paso.siguiente} claves={claves} propio={paso.clave} onCambio={(v) => onCambio({ siguiente: v })} etiqueta="Después ir a" />
        </>
      )}
      {paso.tipo === 'correo' && (
        <>
          <Shared.Field label="Para" hint="Email o {{variable}} con el email."><input value={paso.para || ''} onChange={e => onCambio({ para: e.target.value })} placeholder="jefe@botica.pe" /></Shared.Field>
          <Shared.Field label="Asunto"><input value={paso.asunto || ''} onChange={e => onCambio({ asunto: e.target.value })} /></Shared.Field>
          <Shared.Field label="Cuerpo" hint="Puedes usar {{variables}}."><textarea value={paso.cuerpo || ''} onChange={e => onCambio({ cuerpo: e.target.value })} rows={4} /></Shared.Field>
          <Destino valor={paso.siguiente} claves={claves} propio={paso.clave} onCambio={(v) => onCambio({ siguiente: v })} etiqueta="Después ir a" />
        </>
      )}
      {/* Menús por flujo: menú numerado, consulta y texto libre (PanelPasoMenu.jsx). */}
      <PanelPasoMenu paso={paso} claves={claves} onCambio={onCambio} Destino={Destino} />
      {paso.tipo === 'reporte' && (
        <>
          <Shared.Field label="Reporte">
            <select value={paso.reporte_id || 'ventas_hoy'} onChange={e => onCambio({ reporte_id: e.target.value })}>
              <option value="ventas_hoy">Ventas de hoy</option>
              <option value="cuentas_por_pagar">Cuentas por pagar (30 días)</option>
            </select>
          </Shared.Field>
          <Shared.Field label="Formato">
            <select value={paso.formato || 'texto'} onChange={e => onCambio({ formato: e.target.value })}>
              <option value="texto">Texto en el chat</option>
              <option value="csv">CSV (próximo)</option>
              <option value="pdf">PDF (próximo)</option>
            </select>
          </Shared.Field>
          <Destino valor={paso.siguiente} claves={claves} propio={paso.clave} onCambio={(v) => onCambio({ siguiente: v })} etiqueta="Después ir a" />
        </>
      )}
      {paso.tipo === 'webhook' && (
        <>
          <Shared.Field label="URL" hint="n8n o tu API. Debe responder {texto?, contexto?}."><input value={paso.url || ''} onChange={e => onCambio({ url: e.target.value })} placeholder="https://n8n.tudominio.pe/webhook/..." /></Shared.Field>
          <Shared.Field label="Método">
            <select value={paso.metodo || 'POST'} onChange={e => onCambio({ metodo: e.target.value })}>
              <option value="POST">POST</option>
              <option value="GET">GET</option>
            </select>
          </Shared.Field>
          <Shared.Field label="Secreto" hint="Viaja en la cabecera X-Flow-Secret."><input value={paso.secreto || ''} onChange={e => onCambio({ secreto: e.target.value })} autoComplete="off" /></Shared.Field>
          <Shared.Field label="Timeout (0 = 8 s)"><input type="number" min={0} max={30} value={paso.timeout_segs ?? 0} onChange={e => onCambio({ timeout_segs: Number(e.target.value) })} /></Shared.Field>
          <Destino valor={paso.siguiente} claves={claves} propio={paso.clave} onCambio={(v) => onCambio({ siguiente: v })} etiqueta="Después ir a" />
        </>
      )}
      {(paso.tipo === 'humano' || paso.tipo === 'pedido') && (
        <>
          <p className="wa2-linea">{paso.tipo === 'humano'
            ? 'Cierra el flujo y lo marca como derivado: los siguientes mensajes los ve el equipo.'
            : 'Cierra el flujo y avisa al pod: los siguientes mensajes los toma el bot de ventas.'}</p>
          <Shared.Field label="Mensaje de puente (opcional)"><input value={paso.mensaje || ''} onChange={e => onCambio({ mensaje: e.target.value })}
            placeholder={paso.tipo === 'humano' ? 'Te comunico con una persona del equipo…' : 'Te paso con ventas para tomar tu pedido…'} /></Shared.Field>
        </>
      )}
      <div className="wfl-form-pie">
        {esInicio ? <span className="wa2-linea">Es el paso inicial.</span>
          : <Shared.Button size="sm" onClick={onHacerInicio}>Hacer inicial</Shared.Button>}
        <Shared.Button size="sm" onClick={onBorrar}>Borrar paso</Shared.Button>
      </div>
    </div>
  );
}

/* Encuesta nativa de WhatsApp: el cliente vota con un toque. Una sola
 * respuesta por persona; cada opción lleva su destino (una flecha por opción
 * en el lienzo). Las opciones van en texto fijo: el voto vuelve como huella
 * del texto exacto, por eso no aceptan {{variables}} (la pregunta sí). */
function PanelEncuesta({ paso, claves, onCambio }) {
  const ops = paso.opciones || [];
  const cambiarOpcion = (i, parche) => onCambio({ opciones: ops.map((x, j) => (j === i ? { ...x, ...parche } : x)) });
  return (
    <>
      <Shared.Field label="Pregunta" hint="Hasta 255 caracteres. Puedes usar {{variables}} del flujo.">
        <textarea value={paso.texto || ''} onChange={e => onCambio({ texto: e.target.value })} rows={3} maxLength={255}
          placeholder="¿Cómo te atendimos hoy?" />
      </Shared.Field>
      <Shared.Field label="Icono (opcional)"><input value={paso.icono || ''} onChange={e => onCambio({ icono: e.target.value })} placeholder="🗳️" maxLength={8} /></Shared.Field>
      <div className="wfl-sub">
        <b>Opciones ({ops.length} de {ENCUESTA_MAX_OPCIONES} máx.)</b>
        <span className="wa2-linea">Se elige una sola. Si el cliente escribe en vez de tocar, vale el número o el texto de la opción.</span>
        {ops.map((o, i) => (
          <div key={i} className="wfl-fila">
            <input value={o.etiqueta} aria-label={`Texto opción ${i + 1}`} maxLength={100} onChange={e => cambiarOpcion(i, { etiqueta: e.target.value })} />
            <input value={o.id} aria-label={`Id opción ${i + 1}`} onChange={e => cambiarOpcion(i, { id: e.target.value })} />
            <select value={o.ir_a || ''} aria-label={`Destino opción ${i + 1}`} onChange={e => cambiarOpcion(i, { ir_a: e.target.value })}>
              <option value="">— destino —</option>
              {claves.filter(c => c !== paso.clave).map(c => <option key={c} value={c}>{c}</option>)}
            </select>
            {ops.length > ENCUESTA_MIN_OPCIONES && (
              <button type="button" className="wfl-x" aria-label={`Quitar opción ${i + 1}`} onClick={() => onCambio({ opciones: ops.filter((_, j) => j !== i) })}>✕</button>
            )}
          </div>
        ))}
        {ops.length < ENCUESTA_MAX_OPCIONES && (
          <Shared.Button size="sm" onClick={() => onCambio({ opciones: [...ops, { id: idOpcionLibre(ops), etiqueta: `Opción ${ops.length + 1}`, ir_a: '' }] })}>+ Opción</Shared.Button>
        )}
      </div>
      <Shared.Field label="Si escribe otra cosa" hint="Se le recuerdan las opciones numeradas; la encuesta no se reenvía.">
        <input value={paso.mensaje_error || ''} onChange={e => onCambio({ mensaje_error: e.target.value })}
          placeholder="Para responder, toca una opción de la encuesta o escribe su número:" />
      </Shared.Field>
    </>
  );
}

export default FlujosBuilder;
