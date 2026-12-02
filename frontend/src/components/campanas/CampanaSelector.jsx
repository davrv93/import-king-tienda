// Filtro de campañas de la pantalla Órdenes (solo con la app instalada):
// «Todas · Sin campaña · cada campaña», se pueden marcar varias, + «Agrupar por campaña».
// El valor es la lista de marcadas: 'sin' (sin campaña) o el id de cada campaña como texto.
import React from 'react';

export default function CampanaSelector({ campanas = [], value = [], onChange, agrupar = false, onAgrupar, sinCampana = null }) {
  const alternar = (id) => onChange?.(value.includes(id) ? value.filter((x) => x !== id) : [...value, id]);
  const opciones = [
    { id: 'sin', nombre: sinCampana != null ? `Sin campaña (${sinCampana})` : 'Sin campaña' },
    ...campanas.map((c) => ({ id: String(c.id), nombre: c.nombre })),
  ];
  return (
    <div className="cmp-filtro">
      <div className="cmp-chips" role="group" aria-label="Campañas">
        <span>Campañas</span>
        <button type="button" aria-pressed={value.length === 0} onClick={() => onChange?.([])}>Todas</button>
        {opciones.map((o) => (
          <button key={o.id} type="button" aria-pressed={value.includes(o.id)} onClick={() => alternar(o.id)}>{o.nombre}</button>
        ))}
      </div>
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
