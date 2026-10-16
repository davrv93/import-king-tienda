import React, { useCallback, useEffect, useState } from 'react';
import * as Shared from '../core/shared.jsx';

const { apiFetch } = Shared;

/* ════════════════════════════════════════════════════════════════════════════
 * Quién procesa los avisos y los mensajes: PHP o el motor Go.
 *
 * NO es el servidor de WhatsApp (eso es el interruptor de arriba: Evolution
 * API o Evolution Go, por dónde SALE el mensaje). Esto decide QUIÉN evalúa los
 * avisos, drena la cola y contesta los entrantes. Escribe
 * `whatsapp.despachador_go` (PUT /avisos/procesador), que Laravel y el pod
 * leen en caliente: el cambio se nota en la pasada siguiente, sin redesplegar.
 *
 * Lo que se enseña como «EN USO» es lo que procesa DE VERDAD a esta botica,
 * no lo elegido: si el motor Go no late, o el servidor de esta botica es el
 * Node (con el que el motor Go no sabe hablar), procesa PHP y la pantalla lo
 * dice con su motivo. Así nunca queda una botica sin procesar creyendo que sí.
 *
 * Se esconde en las instancias sin motor Go: un interruptor con una sola
 * opción real es ruido. Con un backend que todavía no tiene la ruta (404),
 * también: la pantalla sigue como antes.
 *
 * Vive fuera de VinculacionWhatsApp (y en su propio fichero) por lo mismo que
 * InterruptorMotor: declarado dentro, React lo remontaría en cada sondeo.
 * ══════════════════════════════════════════════════════════════════════════ */

const PROCESADORES = [
  {
    id: 'php',
    nombre: 'PHP (Laravel)',
    etiqueta: 'DE SIEMPRE',
    detalle: 'El que procesó siempre los avisos, el bot y los mensajes que llegan.',
  },
  {
    id: 'go',
    nombre: 'Motor Go',
    etiqueta: 'NUEVO',
    detalle: 'Hace lo mismo con mucha menos memoria. Solo funciona con el servidor Evolution Go.',
  },
];

const nombreDe = (id) => (PROCESADORES.find(p => p.id === id) || PROCESADORES[0]).nombre;

function hace(seg) {
  if (seg === null || seg === undefined) return '';
  if (seg < 90) return 'hace un momento';
  if (seg < 3600) return `hace ${Math.round(seg / 60)} min`;
  return `hace ${Math.round(seg / 3600)} h`;
}

export function ProcesadorWhatsApp({ dialog, toast, compacto = false, recargar }) {
  const [datos, setDatos] = useState(null);
  const [ocupado, setOcupado] = useState(false);
  const [nota, setNota] = useState('');
  const [error, setError] = useState('');

  const leer = useCallback(async () => {
    try {
      setDatos(await apiFetch('/avisos/procesador'));
    } catch {
      // Ruta ausente (backend anterior) o sin permiso: no se pinta nada.
      setDatos(null);
    }
  }, []);

  // `recargar` cambia cuando cambia el servidor de WhatsApp: el reparto
  // depende de él, así que se vuelve a preguntar.
  useEffect(() => { leer(); }, [leer, recargar]);

  if (!datos) return null;
  const pod = datos.pod || {};
  if (!pod.instalado && datos.elegido !== 'go') return null;

  const cambiar = async (destino) => {
    if (ocupado || destino === datos.elegido) return;
    setError('');
    setNota('');
    const ok = await dialog.confirm({
      title: `Procesar con ${nombreDe(destino)}`,
      text: 'Este ajuste vale para toda la instalación, no solo para esta botica.\n\n'
        + (destino === 'go'
          ? 'Desde la próxima pasada, el motor Go evalúa los avisos, envía la cola y contesta los mensajes '
            + 'de las boticas que usan Evolution Go. Las que usan Evolution API las sigue procesando PHP. '
            + 'Si el motor Go deja de responder, PHP retoma solo en unos minutos.'
          : 'Desde la próxima pasada, PHP vuelve a procesar los avisos, la cola y los mensajes de todas las boticas. '
            + 'No se pierde nada de lo que ya está en cola.'),
      confirmText: `Pasar a ${nombreDe(destino)}`,
    });
    if (!ok) return;

    setOcupado(true);
    try {
      const res = await apiFetch('/avisos/procesador', {
        method: 'PUT',
        body: JSON.stringify({ procesador: destino }),
      });
      setDatos(res || null);
      setNota(res?.message || '');
      toast?.(res?.efectivo === destino
        ? `Los avisos ahora los procesa ${nombreDe(destino)}.`
        : 'Guardado, pero esta botica la sigue procesando PHP: lee el motivo.', res?.efectivo === destino ? 'success' : 'warning');
    } catch (err) {
      setError(err.message || 'No se pudo cambiar quién procesa los avisos.');
    } finally {
      setOcupado(false);
    }
  };

  const avisos = Array.isArray(datos.avisos) ? datos.avisos : [];
  const cabecera = (
    <>
      <b>Quién procesa los avisos</b>
      <span className={`wav-tag${datos.efectivo === datos.elegido ? ' ok' : ' warn'}`}>
        EN USO: {nombreDe(datos.efectivo).toUpperCase()}
      </span>
    </>
  );
  const cuerpo = (
    <>
      <p className="wav-vinc-p">
        El programa que decide qué aviso sale, envía la cola y contesta los mensajes que llegan. No es el
        servidor de WhatsApp de arriba: ese es por dónde sale el mensaje. Cambiarlo <b>no</b> pide volver a
        vincular el teléfono.
      </p>

      <div className="wav-mot-op" role="radiogroup" aria-label="Quién procesa los avisos de WhatsApp">
        {PROCESADORES.map(op => {
          const sinGo = op.id === 'go' && !pod.disponible && datos.elegido !== 'go';
          return (
            <button
              key={op.id}
              type="button"
              role="radio"
              aria-checked={datos.elegido === op.id}
              className="wav-mot-btn"
              disabled={ocupado || sinGo}
              title={sinGo ? 'El motor Go no está respondiendo en esta instancia.' : undefined}
              onClick={() => cambiar(op.id)}
            >
              <b>
                {op.nombre}
                <span className="wav-tag">{op.etiqueta}</span>
                {datos.elegido === op.id && <span className="wav-tag ok">ELEGIDO</span>}
              </b>
              <span>{op.detalle}</span>
            </button>
          );
        })}
      </div>

      <p className="wav-vinc-p" role="status">
        Motor Go:{' '}
        {pod.disponible
          ? <>responde{pod.latido_hace !== null && pod.latido_hace !== undefined ? ` (última señal ${hace(pod.latido_hace)})` : ''}.</>
          : <b>no responde{pod.latido_hace !== null && pod.latido_hace !== undefined ? ` (última señal ${hace(pod.latido_hace)})` : ''}</b>}
        {' '}Se aplica a toda la instalación.
      </p>

      {datos.motivo && (
        <p className="wav-tip" role="status"><span><b>Esta botica la procesa PHP.</b> {datos.motivo}</span></p>
      )}
      {avisos.map(a => (
        <p key={a} className="wav-tip"><span>{a}</span></p>
      ))}

      {ocupado && <p className="wav-vinc-p">Cambiando quién procesa los avisos…</p>}
      {nota && !datos.motivo && <p className="wav-vinc-p" role="status">{nota}</p>}
      {error && <p className="wav-vinc-err" role="alert">{error}</p>}
    </>
  );

  if (compacto) {
    return (
      <details className="wav-mot wav-mot-plegable">
        <summary className="wav-mot-hd">{cabecera}</summary>
        {cuerpo}
      </details>
    );
  }
  return (
    <div className="wav-mot">
      <div className="wav-mot-hd">{cabecera}</div>
      {cuerpo}
    </div>
  );
}

export default ProcesadorWhatsApp;
