// Íconos de la vista Lotes: SVG de un solo trazo (1.75, currentColor), en lugar
// de glifos unicode («×», «ⓘ», «←», «+») que cambian de forma según la fuente
// del teléfono. Decorativos: el nombre lo lleva el botón (aria-label o texto).

import React from 'react';

const TRAZOS = {
  cerrar: <path d="M6 6l12 12M18 6L6 18" />,
  info: <><circle cx="12" cy="12" r="9" /><path d="M12 11v5M12 7.6v.4" /></>,
  volver: <path d="M15 5l-7 7 7 7" />,
  mas: <path d="M12 5v14M5 12h14" />,
};

export default function Icono({ nombre, tam = 16 }) {
  return (
    <svg className="lt-ico" width={tam} height={tam} viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      {TRAZOS[nombre]}
    </svg>
  );
}
