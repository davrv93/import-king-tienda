// ─────────────────────────────────────────────────────────────────────────────
// El punto de quiebre móvil, en UN solo sitio.
//
// `styles.css` tiene 169 reglas @media repartidas en 54 anchos distintos, desde
// 1400px hasta 58px. Nadie puede decir qué pasa a 700px sin leer la hoja
// entera, y por eso hay dos sistemas móviles superpuestos: el bloque de 768px
// esconde del sexto botón de la barra inferior en adelante y el de 900px, nueve
// mil líneas más abajo, los devuelve con !important.
//
// Lo nuevo se cuelga de ESTE número y de `styles/movil.css`. Las anchuras
// viejas se retiran vista por vista, a medida que cada una pasa al patrón
// nuevo; quitarlas de golpe rompería pantallas que nadie está mirando.
// ─────────────────────────────────────────────────────────────────────────────
import { useEffect, useState } from 'react';

export const PUNTO_MOVIL = 640;
export const CONSULTA_MOVIL = `(max-width: ${PUNTO_MOVIL}px)`;

/** ¿Estamos en pantalla angosta AHORA? Sirve fuera de React. */
export function esMovilAhora() {
  try {
    return window.matchMedia(CONSULTA_MOVIL).matches;
  } catch {
    // Entorno sin matchMedia (pruebas en node, un render de servidor): se
    // asume escritorio. Equivocarse hacia el escritorio deja una tabla donde
    // podría haber tarjetas; equivocarse al revés deja al cajero sin columnas.
    return false;
  }
}

/**
 * Se vuelve a pintar cuando se cruza el punto de quiebre.
 *
 * Es deliberado que esto sea JavaScript y no solo CSS: una tabla y una lista de
 * tarjetas no son el mismo marcado, y pintar los dos para esconder uno duplica
 * el DOM de cada pantalla con datos. En una t3a.small con 2 GiB, eso se nota.
 */
export function useEsMovil() {
  const [movil, setMovil] = useState(esMovilAhora);
  useEffect(() => {
    let mq;
    try {
      mq = window.matchMedia(CONSULTA_MOVIL);
    } catch {
      return undefined;
    }
    const alCambiar = (e) => setMovil(e.matches);
    // Safari < 14 no tiene addEventListener en MediaQueryList. En un celular de
    // mostrador eso no es una hipótesis: es el iPhone que ya estaba ahí.
    if (mq.addEventListener) mq.addEventListener('change', alCambiar);
    else mq.addListener(alCambiar);
    setMovil(mq.matches);
    return () => {
      if (mq.removeEventListener) mq.removeEventListener('change', alCambiar);
      else mq.removeListener(alCambiar);
    };
  }, []);
  return movil;
}
