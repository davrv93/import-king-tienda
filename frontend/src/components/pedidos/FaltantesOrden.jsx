// Lo que le falta al cliente de una orden y qué se decidió hacer (cambiar por otro,
// esperar a que llegue o devolver el dinero). Se decide en «Pedidos por cliente»;
// aquí solo se lee, para que quien despacha la orden lo vea sin cambiar de pantalla.
import '../../styles/vistas/faltantes.css';
import React from 'react';
import { textoDecision } from '../../core/pedidosCliente.js';

// Clases escritas enteras (nunca armadas con plantilla): así la purga de CSS las ve.
const CLASE = { cambiar: 'flt-item flt-cambiar', esperar: 'flt-item flt-esperar', devolver: 'flt-item flt-devolver' };

export default function FaltantesOrden({ faltantes }) {
  if (!Array.isArray(faltantes) || faltantes.length === 0) return null;
  return (
    <ul className="flt" aria-label="Lo que le falta a este cliente">
      {faltantes.map((f, i) => (
        <li key={i} className={CLASE[f.decision] || 'flt-item'}>
          Falta {f.producto}{f.cantidad > 0 ? ` ×${f.cantidad}` : ''}: {textoDecision(f)}
        </li>
      ))}
    </ul>
  );
}
