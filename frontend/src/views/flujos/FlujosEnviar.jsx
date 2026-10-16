import React, { useState } from 'react';
import * as Shared from '../../core/shared.jsx';
import { enviarFlujo } from './flujosApi.js';

/* Enviar encuesta: dispara un flujo activo a una lista de números, uno por
 * línea. El motor pide permiso por cada uno (baja = vetado) y no duplica a
 * quien ya tiene el flujo en curso. Máx. 200 por envío. */

function parseNumeros(texto) {
  return String(texto || '')
    .split(/[\n,;]+/)
    .map(s => s.trim())
    .filter(Boolean);
}

export function FlujosEnviar({ flujo, onCerrar, toast = () => {} }) {
  const [texto, setTexto] = useState('');
  const [enviando, setEnviando] = useState(false);
  const [resultado, setResultado] = useState(null);

  const lista = parseNumeros(texto);

  const lanzar = async () => {
    if (!lista.length) { toast('Pega al menos un número.', 'warning'); return; }
    if (lista.length > 200) { toast('Máx. 200 números por envío.', 'warning'); return; }
    setEnviando(true);
    setResultado(null);
    try {
      const r = await enviarFlujo(flujo.id, lista);
      setResultado(r?.data ?? r);
    } catch (e) { toast(e.message || 'No se pudo enviar.', 'error'); }
    finally { setEnviando(false); }
  };

  return (
    <Shared.Modal open title={`Enviar: ${flujo.nombre}`} onClose={onCerrar}
      footer={<>
        <Shared.Button onClick={onCerrar}>Cerrar</Shared.Button>
        <Shared.Button variant="primary" onClick={lanzar} disabled={enviando || !lista.length}>
          {enviando ? 'Enviando…' : `Enviar a ${lista.length}`}
        </Shared.Button>
      </>}>
      <div className="wfl-form">
        <p className="wa2-linea">
          Sale el primer paso del flujo a cada número. Quien está de baja no recibe nada
          y quien ya tiene el flujo en curso no lo recibe dos veces.
        </p>
        <Shared.Field label="Números (uno por línea)" hint="Con código de país. Se ignoran duplicados y mal escritos.">
          <textarea value={texto} onChange={e => setTexto(e.target.value)} rows={6} placeholder={'51999888777\n51999666555'} />
        </Shared.Field>
        {resultado && (
          <div className="wfl-sub">
            <b>Resultado</b>
            <ul className="wfl-vista">
              {resultado.programados != null
                ? <li><b>{resultado.programados}</b> en camino (salen de a uno por segundo)</li>
                : <li><b>{resultado.enviados ?? 0}</b> enviados</li>}
              <li><b>{resultado.vetados ?? 0}</b> en baja (no reciben)</li>
              <li><b>{resultado.activos ?? 0}</b> ya estaban en el flujo</li>
              <li><b>{resultado.invalidos ?? 0}</b> números inválidos</li>
              <li><b>{resultado.fallos ?? 0}</b> fallos (sin permiso o sin red)</li>
            </ul>
            <p className="wa2-linea">Cada envío queda en la Bitácora y las respuestas caen al Reporte del flujo.</p>
          </div>
        )}
      </div>
    </Shared.Modal>
  );
}

export default FlujosEnviar;
