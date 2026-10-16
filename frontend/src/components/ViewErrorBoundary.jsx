import React from 'react';
import { purgeServiceWorkers } from '../core/pwaMode.js';

/**
 * Límite de error alrededor del área de vistas del sidebar.
 *
 * Motivo: cada vista se carga por lazy import (un chunk JS aparte). Sin
 * conexión, si el chunk aún no está en caché, el import() falla y —sin un
 * ErrorBoundary— toda la app se cae con pantalla en blanco. Aquí atrapamos ese
 * error (y cualquier error de render de la vista) y mostramos un aviso claro,
 * dejando el menú lateral usable para navegar a otra sección.
 *
 * Se usa con `key={logicalView}` para que al cambiar de vista el límite se
 * reinicie solo.
 */
export class ViewErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { error: null };
  }

  static getDerivedStateFromError(error) {
    return { error };
  }

  componentDidCatch(error, info) {
    // Sin esto, React (producción) se traga el stack y depurar un «No se
    // pudo abrir esta sección» era a ciegas (2026-09-03).
    try { console.error('[ViewErrorBoundary]', error, info?.componentStack); } catch { /* noop */ }
  }

  render() {
    if (!this.state.error) return this.props.children;

    const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
    const msg = String(this.state.error?.message || '');
    const isChunk = /dynamically imported module|failed to fetch|load failed|importing a module script|error loading/i.test(msg);
    // «Recargar» también limpia el service worker y sus cachés antes de
    // recargar: el 13-09-2026 una cajera quedó atascada en esta pantalla y
    // recargar a secas volvía a pasar por la misma caché. Tras la purga, la
    // siguiente carga viene entera de la red y el SW se reinstala limpio.
    // Nunca puede impedir la recarga: cada paso va en su try.
    const reload = async () => {
      try { await purgeServiceWorkers(); } catch { /* noop */ }
      try {
        if (typeof caches !== 'undefined') {
          const keys = await caches.keys();
          await Promise.all(keys.map((k) => caches.delete(k).catch(() => false)));
        }
      } catch { /* noop */ }
      try { window.location.reload(); } catch { /* noop */ }
    };
    // El detalle del error, en letra pequeña: sin él, quien lo ve sólo puede
    // decir «no se pudo abrir esta sección» y quien lo arregla trabaja a ciegas.
    const detalle = msg.slice(0, 220);

    return (
      <section className="panel" style={{ textAlign: 'center', padding: '36px 20px', maxWidth: 560, margin: '24px auto' }}>
        <div style={{ fontSize: 44, marginBottom: 8 }}>{offline ? '📴' : '⚠️'}</div>
        <h2 style={{ margin: '0 0 8px' }}>
          {offline ? 'Esta sección todavía no está disponible sin conexión' : 'No se pudo abrir esta sección'}
        </h2>
        <p className="muted" style={{ maxWidth: 470, margin: '0 auto 16px', lineHeight: 1.5 }}>
          {offline
            ? 'La app está descargando las pantallas para uso offline. Esta aún no estaba lista cuando se cortó el internet: conéctate un momento y ábrela una vez; después quedará disponible también sin conexión.'
            : (isChunk
                ? 'Hay una versión nueva de la app o falló la descarga de esta pantalla. Recarga para continuar.'
                : 'Ocurrió un error al mostrar esta pantalla. Puedes recargar o volver al inicio.')}
        </p>
        <div style={{ display: 'flex', gap: 8, justifyContent: 'center', flexWrap: 'wrap' }}>
          <button className="btn primary" onClick={reload}>Recargar</button>
          {this.props.onHome && (
            <button className="btn ghost" onClick={() => { this.setState({ error: null }); this.props.onHome(); }}>Ir al inicio</button>
          )}
        </div>
        {detalle && !offline && (
          <p className="muted" style={{ marginTop: 14, fontSize: 11.5, fontFamily: 'ui-monospace, monospace', wordBreak: 'break-word', opacity: 0.8 }}>
            Detalle para soporte: {detalle}
          </p>
        )}
      </section>
    );
  }
}
