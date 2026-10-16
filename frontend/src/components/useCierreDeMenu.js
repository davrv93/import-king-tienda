import { useEffect } from 'react';

// Cierra un menú de la barra superior al pulsar fuera o con Escape, y en ese
// caso devuelve el foco al botón que lo abrió: quien navega con teclado no se
// queda con el foco perdido en un nodo que ya no existe. Antes cada menú se
// cerraba a su manera —uno al sacar el ratón, otro solo con clic fuera— y en
// una pantalla táctil el primero no se cerraba nunca.
export function useCierreDeMenu(ref, open, cerrar) {
  useEffect(() => {
    if (!open) return undefined;
    const fuera = (e) => { if (ref.current && !ref.current.contains(e.target)) cerrar(); };
    const tecla = (e) => {
      if (e.key !== 'Escape') return;
      cerrar();
      const disparador = ref.current && ref.current.querySelector('[aria-haspopup]');
      if (disparador) disparador.focus();
    };
    document.addEventListener('mousedown', fuera);
    document.addEventListener('touchstart', fuera, { passive: true });
    document.addEventListener('keydown', tecla);
    return () => {
      document.removeEventListener('mousedown', fuera);
      document.removeEventListener('touchstart', fuera);
      document.removeEventListener('keydown', tecla);
    };
  }, [ref, open, cerrar]);
}
