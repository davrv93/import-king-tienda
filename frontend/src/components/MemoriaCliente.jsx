// ═══════════════════════════════════════════════════════════════════════════
// Memoria del bot sobre UN cliente (backend: App\Support\Botica\Bot\Memoria).
//
// Muestra lo que el bot recuerda entre conversaciones —tipo de cliente, compras
// pagadas, perfumes que ha consultado, pedido en curso, primer y último
// contacto—, deja editar las «Notas del vendedor» (el bot nunca las lee ni las
// escribe) y permite olvidar al cliente. Solo hechos: no hay texto de mensajes.
// ═══════════════════════════════════════════════════════════════════════════

import '../styles/vistas/whatsapp-ventas.css';
import React, { useCallback, useEffect, useState } from 'react';
import { apiFetch, asArray, Button, useDialog } from '../core/shared.jsx';

const MAX_NOTAS = 1000;

export default function MemoriaCliente({ numero, aviso, onOlvidado }) {
  const { dialog, dialogEl } = useDialog();
  const [datos, setDatos] = useState(null);          // { memoria, hechos, disponible }
  const [notas, setNotas] = useState('');
  const [guardadas, setGuardadas] = useState('');    // lo último que hay en el servidor
  const [error, setError] = useState('');
  const [guardando, setGuardando] = useState(false);
  const [borrando, setBorrando] = useState(false);

  const aplicar = useCallback((r) => {
    setDatos(r);
    const n = String(r?.memoria?.notas || '');
    setNotas(n);
    setGuardadas(n);
  }, []);

  useEffect(() => {
    let vivo = true;
    setDatos(null); setError('');
    apiFetch(`/botica/whatsapp/prospectos/${numero}/memoria`)
      .then((r) => { if (vivo) aplicar(r); })
      .catch((e) => { if (vivo) setError(e.message || 'No se pudo leer la memoria.'); });
    return () => { vivo = false; };
  }, [numero, aplicar]);

  const guardar = async () => {
    setGuardando(true);
    try {
      const r = await apiFetch(`/botica/whatsapp/prospectos/${numero}/memoria`, { method: 'PUT', body: { notas } });
      aplicar(r);
      aviso('Notas guardadas.', 'success');
    } catch (e) {
      aviso(e.message || 'No se pudieron guardar las notas.', 'danger');
    } finally {
      setGuardando(false);
    }
  };

  const olvidar = async () => {
    const seguro = await dialog.confirm({
      title: '¿Olvidar a este cliente?',
      text: 'El bot dejará de recordar sus perfumes, su pedido en curso y tus notas. El chat y sus órdenes no se borran. La próxima vez que escriba lo tratará como cliente nuevo.',
      confirmText: 'Sí, olvidarlo',
      danger: true,
    });
    if (!seguro) return;
    setBorrando(true);
    try {
      const r = await apiFetch(`/botica/whatsapp/prospectos/${numero}/memoria`, { method: 'DELETE' });
      aplicar(r);
      aviso('El bot ya no recuerda a este cliente.', 'success');
      onOlvidado?.();
    } catch (e) {
      aviso(e.message || 'No se pudo olvidar al cliente.', 'danger');
    } finally {
      setBorrando(false);
    }
  };

  if (error) return <p className="muted">{error}</p>;
  if (!datos) return <p className="muted">Cargando memoria…</p>;

  const hechos = asArray(datos.hechos);
  const existe = Boolean(datos.memoria?.existe);
  const cambio = notas !== guardadas;

  return (
    <div className="mem">
      {dialogEl}
      {datos.disponible === false && (
        <p className="wv-nota">La memoria del bot todavía no está instalada en esta empresa (falta la migración).</p>
      )}

      <section className="mem-seccion" aria-label="Lo que el bot recuerda">
        <h3>Lo que el bot recuerda</h3>
        {hechos.length > 0 ? (
          <dl className="mem-hechos">
            {hechos.map((h) => (
              <div key={h.clave} className="mem-hecho">
                <dt>{h.etiqueta}</dt>
                <dd>{h.valor}</dd>
              </div>
            ))}
          </dl>
        ) : (
          <p className="muted mem-vacio">El bot todavía no recuerda nada de este cliente. Se va llenando solo cuando conversa con él.</p>
        )}
        <p className="mem-aviso">Solo se guardan hechos (perfumes, pedido, contadores). Nunca el texto de los mensajes.</p>
      </section>

      <section className="mem-seccion" aria-label="Notas del vendedor">
        <h3 id="mem-notas-t">Notas del vendedor</h3>
        <textarea
          id="mem-notas"
          aria-labelledby="mem-notas-t"
          className="mem-notas"
          rows={4}
          maxLength={MAX_NOTAS}
          value={notas}
          onChange={(e) => setNotas(e.target.value)}
          placeholder="Por ejemplo: prefiere Lattafa, paga por Yape, recoge en tienda…"
        />
        <div className="mem-notas-pie">
          <small className="muted">Las ves tú y tu equipo; el bot no las lee ni las escribe. {notas.length}/{MAX_NOTAS}</small>
          <Button variant="primary" onClick={guardar} disabled={guardando || !cambio}>{guardando ? 'Guardando…' : 'Guardar'}</Button>
        </div>
      </section>

      <section className="mem-seccion mem-peligro" aria-label="Olvidar">
        <div>
          <h3>Olvidar a este cliente</h3>
          <p className="muted">Borra lo que el bot recuerda de él: perfumes, pedido en curso y notas.</p>
        </div>
        <Button variant="danger" onClick={olvidar} disabled={borrando || (!existe && !hechos.length)}>{borrando ? 'Olvidando…' : 'Olvidar a este cliente'}</Button>
      </section>
    </div>
  );
}
