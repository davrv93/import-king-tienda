// Ayuda contextual que funciona con el dedo: un botón «ⓘ» que abre y cierra una
// burbuja con la explicación. Reemplaza al atributo `title`, que en el teléfono
// no se ve nunca y que el teclado no alcanza.

import React, { useEffect, useRef, useState } from 'react';
import Icono from './Iconos.jsx';

export default function Ayuda({ texto, etiqueta = 'Qué significa' }) {
  const [abierto, setAbierto] = useState(false);
  const ref = useRef(null);
  useEffect(() => {
    if (!abierto) return undefined;
    const fuera = (e) => { if (!ref.current?.contains(e.target)) setAbierto(false); };
    const esc = (e) => { if (e.key === 'Escape') { e.stopPropagation(); setAbierto(false); } };
    document.addEventListener('pointerdown', fuera);
    document.addEventListener('keydown', esc, true);
    return () => { document.removeEventListener('pointerdown', fuera); document.removeEventListener('keydown', esc, true); };
  }, [abierto]);
  return (
    <span className="lt-tip" ref={ref}>
      <button type="button" className="lt-tip-btn" aria-label={etiqueta} aria-expanded={abierto} onClick={() => setAbierto((v) => !v)}>
        <Icono nombre="info" tam={14} />
      </button>
      {abierto && <span className="lt-tip-burbuja" role="status">{texto}</span>}
    </span>
  );
}
