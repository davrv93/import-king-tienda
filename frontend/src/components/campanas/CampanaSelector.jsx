// Selector de campaña de la pantalla Órdenes (solo con la app instalada):
// «Todas · Sin campaña · cada campaña con su rango» + «Agrupar por campaña».
// El valor es '' (todas), 'sin' (sin campaña) o el id de la campaña como texto.
import React from 'react';
import { etiquetaOpcion } from '../../core/campanas.js';

export default function CampanaSelector({ campanas = [], value = '', onChange, agrupar = false, onAgrupar, sinCampana = null }) {
  return (
    <div className="cmp-filtro">
      <label className="cmp-filtro-sel">
        <span>Campaña</span>
        <select aria-label="Campaña" value={value} onChange={(e) => onChange?.(e.target.value)}>
          <option value="">Todas</option>
          <option value="sin">{sinCampana != null ? `Sin campaña (${sinCampana})` : 'Sin campaña'}</option>
          {campanas.map((c) => <option key={c.id} value={String(c.id)}>{etiquetaOpcion(c)}</option>)}
        </select>
      </label>
      <label className="cmp-agrupar">
        <input type="checkbox" checked={!!agrupar} onChange={(e) => onAgrupar?.(e.target.checked)} />
        Agrupar por campaña
      </label>
      {campanas.length === 0 && (
        <span className="cmp-filtro-ayuda">Aún no hay campañas: créalas en Tienda → Campañas y las órdenes nuevas caerán en la abierta.</span>
      )}
    </div>
  );
}
