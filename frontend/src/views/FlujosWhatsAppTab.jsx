import React, { Suspense, useCallback, useEffect, useState } from 'react';
import * as Shared from '../core/shared.jsx';
import { listarFlujos, eliminarFlujo, activarFlujo, pausarFlujo, probarFlujo } from './flujos/flujosApi.js';
import { TIPOS_PASO } from './flujos/flujoEsquema.js';
import { FlujosReporte } from './flujos/FlujosReporte.jsx';
import { FlujosEnviar } from './flujos/FlujosEnviar.jsx';
import '../styles/flujos-whatsapp.css';

/* ════════════════════════════════════════════════════════════════════════════
 * Flujos conversacionales — pestaña «Flujos» de Avisos por WhatsApp v2.
 *
 * FASE 2. Lista real (la sirve evolution-go vía el pod) + constructor visual
 * diferido (React Flow solo se carga al abrir el builder). Sin pod o sin
 * instancia vinculada, la lista explica qué falta en vez de fallar en seco.
 * ══════════════════════════════════════════════════════════════════════════ */

const FlujosBuilder = React.lazy(() => import('./flujos/FlujosBuilder.jsx'));

const PASOS_INFO = [
  ['💬', 'Mensaje con icono y texto'],
  ['🔘', 'Botones (máx. 3 por paso)'],
  ['📋', 'Listas y secciones'],
  ['✋', 'Espera y valida la respuesta'],
  ['🔀', 'Condición y alternativas'],
  ['🤖', 'Paso con IA de Gemini'],
  ['📊', 'Exporta un reporte'],
  ['✉️', 'Envía un correo'],
  ['🔗', 'Llama a n8n o a tu URL'],
  ['🧑‍💼', 'Deriva a una persona'],
  ['🛒', 'Toma un pedido'],
];

const ESTADO_TONO = { activo: 'ok', borrador: 'neutral', pausado: 'warning', archivado: 'neutral' };

export function FlujosTab({ toast = () => {}, dialog }) {
  const [vista, setVista] = useState({ nombre: 'lista' });
  const [flujos, setFlujos] = useState(null);
  const [error, setError] = useState('');
  const [cargando, setCargando] = useState(false);
  const [vistaPrevia, setVistaPrevia] = useState(null);
  const [enviarA, setEnviarA] = useState(null);

  const cargar = useCallback(async () => {
    setCargando(true);
    setError('');
    try {
      const datos = await listarFlujos();
      setFlujos(Array.isArray(datos) ? datos : []);
    } catch (e) {
      setError(e.message || 'No se pudo cargar la lista.');
      setFlujos([]);
    } finally { setCargando(false); }
  }, []);

  useEffect(() => { cargar(); }, [cargar]);

  const abrirBuilder = (flujo = null) => setVista({ nombre: 'builder', flujo });

  const volver = (recargar) => {
    setVista({ nombre: 'lista' });
    if (recargar) cargar();
  };

  const borrar = async (flujo) => {
    const ok = dialog ? await dialog.confirm({
      title: `¿Borrar «${flujo.nombre}»?`,
      text: 'Se borra la definición. Las conversaciones en curso se abandonan.',
      confirmText: 'Sí, borrar', danger: true,
    }) : true;
    if (!ok) return;
    try { await eliminarFlujo(flujo.id); toast('Flujo borrado.', 'success'); cargar(); }
    catch (e) { toast(e.message || 'No se pudo borrar.', 'error'); }
  };

  const cambiarEstado = async (flujo, activar) => {
    if (activar) {
      const ok = dialog ? await dialog.confirm({
        title: `¿Activar «${flujo.nombre}»?`,
        text: 'evolution-go empezará a responder con este flujo a quien escriba la entrada.',
        confirmText: 'Sí, activar',
      }) : true;
      if (!ok) return;
    }
    try {
      await (activar ? activarFlujo(flujo.id) : pausarFlujo(flujo.id));
      toast(activar ? 'Flujo activo.' : 'Flujo pausado.', 'success');
      cargar();
    } catch (e) { toast(e.message || 'No se pudo cambiar el estado.', 'error'); }
  };

  const probar = async (flujo) => {
    try { setVistaPrevia({ nombre: flujo.nombre, pasos: await probarFlujo(flujo.id) }); }
    catch (e) { toast(e.message || 'No se pudo probar.', 'error'); }
  };

  if (vista.nombre === 'builder') {
    return (
      <Suspense fallback={<div className="wa2-card wa2-vacio">Cargando constructor…</div>}>
        <FlujosBuilder flujo={vista.flujo} toast={toast} dialog={dialog}
          onVolver={() => volver(false)} onGuardado={() => volver(true)} />
      </Suspense>
    );
  }

  if (vista.nombre === 'reporte') {
    return <FlujosReporte flujo={vista.flujo} toast={toast} onVolver={() => volver(false)} />;
  }

  return (
    <div className="wfl-grid">
      <section className="wa2-card" aria-label="Flujos conversacionales">
        <header className="wa2-card-hd">
          <h3>Flujos</h3>
          <span className="sub">Preguntas con alternativas: el cliente toca un botón o elige de una lista, paso a paso. Los ejecuta evolution-go.</span>
          <span className="sp" />
          <Shared.Button size="sm" variant="primary" onClick={() => abrirBuilder(null)}>Nuevo flujo</Shared.Button>
        </header>
        <div className="wa2-card-bd">
          {cargando && flujos === null && <div className="wa2-vacio">Cargando…</div>}
          {error && <div className="wa2-note bad" role="alert">{error} <Shared.Button size="sm" onClick={cargar}>Reintentar</Shared.Button></div>}
          {flujos && flujos.length === 0 && !error && (
            <div className="wa2-vacio">Aún no hay flujos. Crea el primero con «Nuevo flujo»: empieza con un mensaje y una pregunta con botones.</div>
          )}
          {flujos && flujos.length > 0 && (
            <table className="std-table wfl-tabla">
              <thead><tr><th>Nombre</th><th>Estado</th><th>Entrada</th><th>Acciones</th></tr></thead>
              <tbody>
                {flujos.map(f => (
                  <tr key={f.id}>
                    <td><b>{f.nombre}</b>{f.descripcion ? <><br /><span className="wa2-linea">{f.descripcion}</span></> : null}</td>
                    <td><Shared.Badge type={ESTADO_TONO[f.estado] || 'neutral'}>{f.estado}</Shared.Badge></td>
                    <td><code>{f.entrada}</code></td>
                    <td>
                      <div className="wfl-acciones">
                        <Shared.Button size="sm" onClick={() => abrirBuilder(f)}>Editar</Shared.Button>
                        <Shared.Button size="sm" onClick={() => setVista({ nombre: 'reporte', flujo: f })}>Reporte</Shared.Button>
                        {f.estado === 'activo' && <Shared.Button size="sm" onClick={() => setEnviarA(f)}>Enviar</Shared.Button>}
                        <Shared.Button size="sm" onClick={() => probar(f)}>Probar</Shared.Button>
                        {f.estado === 'activo'
                          ? <Shared.Button size="sm" onClick={() => cambiarEstado(f, false)}>Pausar</Shared.Button>
                          : <Shared.Button size="sm" onClick={() => cambiarEstado(f, true)}>Activar</Shared.Button>}
                        <Shared.Button size="sm" onClick={() => borrar(f)}>Borrar</Shared.Button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <ul className="wfl-steps" aria-label="Tipos de paso">
            {PASOS_INFO.map(([icono, nombre]) => (
              <li key={nombre}><span aria-hidden="true">{icono}</span>{nombre}</li>
            ))}
          </ul>
          <p className="wa2-linea">Los pasos de negocio se resuelven por callback al pod (Gemini, SMTP y reportes con dato real) o directo a tu URL/n8n. Sin callback, se degradan a texto y la conversación sigue.</p>
        </div>
      </section>

      <section className="wfl-fono" aria-label="Vista previa de un flujo">
        <div className="wfl-fono-hd">Vista previa<span>Así lo ve el cliente en su WhatsApp</span></div>
        <div className="wfl-fono-bd">
          <div className="wfl-burbuja">🏪 ¡Hola! ¿En qué te ayudo hoy?</div>
          <div className="wfl-burbuja">
            💊 ¿Qué quieres consultar?
            <div className="wfl-botones" aria-hidden="true">
              <span>Ver stock</span>
              <span>Horario</span>
              <span>Hablar con alguien</span>
            </div>
          </div>
          <p className="wfl-respaldo">Respaldo en texto (si el teléfono no muestra botones): «Responde 1 stock, 2 horario, 3 persona».</p>
          <div className="wfl-burbuja">
            📋 Elige una opción:
            <div className="wfl-lista" aria-hidden="true">
              <div className="wfl-lista-tit">OPCIONES</div>
              <div className="wfl-lista-fila"><b>Paracetamol 500 mg</b>Stock: 40 · S/ 0.50</div>
              <div className="wfl-lista-fila"><b>Ibuprofeno 400 mg</b>Stock: 12 · S/ 0.80</div>
            </div>
          </div>
          <div className="wfl-burbuja yo">Paracetamol 500 mg</div>
          <div className="wfl-burbuja">✅ Anotado: Paracetamol 500 mg. ¿Algo más?</div>
        </div>
      </section>

      {enviarA && <FlujosEnviar flujo={enviarA} toast={toast} onCerrar={() => setEnviarA(null)} />}

      <Shared.Modal open={!!vistaPrevia} title={vistaPrevia ? `Prueba: ${vistaPrevia.nombre}` : ''} onClose={() => setVistaPrevia(null)}
        footer={<Shared.Button variant="primary" onClick={() => setVistaPrevia(null)}>Entendido</Shared.Button>}>
        <ol className="wfl-vista">
          {(vistaPrevia?.pasos || []).map(v => (
            <li key={v.clave}><b>{v.clave}</b> <span className="wfl-vista-tipo">{TIPOS_PASO[v.tipo]?.label || v.tipo}</span><br />{v.resumen}</li>
          ))}
        </ol>
      </Shared.Modal>
    </div>
  );
}

export default FlujosTab;
