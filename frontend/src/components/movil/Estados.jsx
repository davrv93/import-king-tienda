// ══════════════════════════════════════════════════════════════════════════
// Estados — cargando, vacío, roto, sin señal. Los cuatro de la mesa «Estados»
// del lienzo «Botica Lima Móvil».
//
// Una pantalla sin datos sigue teniendo que decir algo. Ninguno de los cuatro
// enseña un cero de relleno (ley 5 del sistema visual): el esqueleto tiene la
// forma de la lista real, el vacío dice qué pasará cuando haya datos, el fallo
// dice qué NO pasó («no se cobró dos veces») y el «sin señal» dice qué se puede
// seguir haciendo.
//
// Sólo medidas y disposición; todos los colores salen de los tokens.
// ══════════════════════════════════════════════════════════════════════════
import React from 'react';

/** El esqueleto de una lista de tarjetas: icono, dos líneas y un importe. */
export function EsqueletoLista({ filas = 3 }) {
  return (
    <div className="mv-esqueleto" aria-hidden="true">
      {Array.from({ length: filas }).map((_, i) => (
        <div className="mv-esqueleto-fila" key={i}>
          <i className="mv-esqueleto-ico" />
          <span className="mv-esqueleto-lineas">
            <i style={{ width: `${68 - (i % 3) * 12}%` }} />
            <i className="mv-esqueleto-fina" style={{ width: `${42 - (i % 2) * 8}%` }} />
          </span>
          <i className="mv-esqueleto-importe" />
        </div>
      ))}
    </div>
  );
}

/** Vacío que explica: qué no hay todavía, qué pasará cuando lo haya, y qué hacer. */
export function VacioMovil({ icono = '📦', titulo, texto, accion, onAccion, compacto = false }) {
  return (
    <div className={`mv-vacio-estado${compacto ? ' mv-compacto' : ''}`} role="status">
      {!compacto && <span className="mv-vacio-ico" aria-hidden="true">{icono}</span>}
      <strong>{titulo}</strong>
      {texto && <p>{texto}</p>}
      {accion && onAccion && (
        <button type="button" className="btn primary mv-vacio-accion" onClick={onAccion}>{accion}</button>
      )}
    </div>
  );
}

/** Algo falló. Dice qué se perdió y qué no, y ofrece reintentar. */
export function FalloMovil({ titulo, texto, onReintentar, etiquetaReintentar = 'Reintentar', detalle, onDetalle }) {
  return (
    <div className="mv-fallo" role="alert">
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="mv-fallo-ico">
        <circle cx="12" cy="12" r="9" /><path d="M12 8v5M12 16.5v.01" />
      </svg>
      <div className="mv-fallo-texto">
        <strong>{titulo}</strong>
        {texto && <p>{texto}</p>}
        {(onReintentar || onDetalle) && (
          <div className="mv-fallo-acciones">
            {onReintentar && <button type="button" className="btn primary" onClick={onReintentar}>{etiquetaReintentar}</button>}
            {onDetalle && <button type="button" className="btn ghost" onClick={onDetalle}>{detalle || 'Ver detalle'}</button>}
          </div>
        )}
      </div>
    </div>
  );
}

/** Sin internet: qué sigue funcionando y qué no. */
export function SinSenalMovil({ titulo = 'Sin internet', texto = 'Puedes seguir viendo el stock. Cobrar necesita conexión.' }) {
  return (
    <div className="mv-sin-senal" role="status">
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="mv-sin-senal-ico">
        <path d="M5 12.5a10 10 0 0 1 14 0" /><path d="M8.5 16a5 5 0 0 1 7 0" /><path d="M12 19.5v.01" /><path d="m2 2 20 20" />
      </svg>
      <div>
        <strong>{titulo}</strong>
        <p>{texto}</p>
      </div>
    </div>
  );
}
