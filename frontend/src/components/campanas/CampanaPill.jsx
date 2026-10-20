// Etiqueta de campaña: el nombre con el color de su token. Si la orden no
// tiene campaña no pinta nada (mejor vacío que un «Sin campaña» repetido).
import React from 'react';
import { claseColor, etiquetaRango } from '../../core/campanas.js';

export default function CampanaPill({ campana, grande = false, className = '' }) {
  if (!campana?.nombre) return null;
  const rango = etiquetaRango(campana);
  return (
    <span className={`cmp-pill ${claseColor(campana.color)}${grande ? ' grande' : ''}${className ? ` ${className}` : ''}`}
      title={rango ? `Campaña ${campana.nombre} · ${rango}` : `Campaña ${campana.nombre}`}>
      <span className="cmp-punto" aria-hidden="true" />{campana.nombre}
    </span>
  );
}
