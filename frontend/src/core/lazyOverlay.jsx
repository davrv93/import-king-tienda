// ══════════════════════════════════════════════════════════════════════════
// Piezas a demanda fuera de la entrada (plan de rendimiento, tarea 3.1).
//
// La entrada (`index-*.js`) llevaba el Command Center, el chatbot, la guía
// DIGEMID, el chat RAG… aunque casi nunca se abren. Ahora cada una es su propio
// chunk y se monta con `lazyOverlay`, que:
//
//   1. no la descarga hasta que hace falta (`open` verdadero, o tras el primer
//      pintado si es una pieza siempre visible como el lanzador del chatbot);
//   2. una vez abierta la deja montada, como antes (no se pierde su estado al
//      cerrarla);
//   3. si el chunk no llega (sin red y sin haberse precalentado) pinta nada en
//      vez de tumbar la app — y lo reintenta la próxima vez que se abra;
//   4. la PRECALIENTA: cuando la vista de aterrizaje ya pintó sus datos
//      (puerta `pjg:vista-lista`, core/vistaLista.js) y el navegador queda
//      ocioso, baja los chunks registrados de cuatro en cuatro. Así una cajera
//      que se queda sin red después de arrancar sigue teniéndolo todo, sin
//      que la precarga le robe la red al tablero.
//
// `precalentar(loader)` sirve también para chunks que no son overlays (la
// impresión, la vista de formatos de cumplimiento).
// ══════════════════════════════════════════════════════════════════════════
import React, { Suspense, lazy, useEffect, useRef, useState } from 'react';
import { isAppOffline } from './netStatus.js';
import { trasVistaLista } from './vistaLista.js';

const pendientes = [];
let fase = 'espera'; // 'espera' → 'programado' → 'hecho'
const LOTE = 4; // chunks a la vez al precalentar

const esTest = () => {
  try { return import.meta.env?.MODE === 'test'; } catch { return false; }
};

function correrPendientes() {
  // Sin red no se intenta: un import() fallido dispara `vite:preloadError` y
  // main.jsx lo pintaría como «hay una versión nueva». Se espera a la red.
  if (isAppOffline()) {
    window.addEventListener('online', () => alOcio(correrPendientes, 3000), { once: true });
    return;
  }
  // De cuatro en cuatro, con el navegador ocioso entre tanda y tanda: con
  // HTTP/2 doce import() a la vez saturan el enlace de un teléfono.
  const lote = pendientes.splice(0, LOTE);
  if (!lote.length) return;
  Promise.all(lote.map((cargar) => {
    try { return Promise.resolve(cargar()).catch(() => {}); } catch { return null; /* sin red: se reintenta al abrir */ }
  })).then(() => { if (pendientes.length) alOcio(correrPendientes, 3000); });
}

function alOcio(fn, timeout) {
  if (typeof window.requestIdleCallback === 'function') window.requestIdleCallback(fn, { timeout });
  else setTimeout(fn, 1200);
}

// Cuando la vista de aterrizaje pintó sus datos y el hilo principal quedó
// libre: no compite con el arranque.
function programar() {
  if (fase !== 'espera' || typeof window === 'undefined' || esTest()) return;
  fase = 'programado';
  trasVistaLista(() => { fase = 'hecho'; correrPendientes(); });
}

/** Registra un chunk para bajarlo en segundo plano tras el primer pintado. */
export function precalentar(cargar) {
  if (typeof cargar !== 'function') return;
  pendientes.push(cargar);
  if (fase === 'hecho') alOcio(correrPendientes, 3000);
  else programar();
}

/** true cuando la vista de aterrizaje pintó y el navegador quedó ocioso (para 'idle'). */
function useTrasPintar(activo) {
  const [listo, setListo] = useState(false);
  useEffect(() => {
    if (!activo || listo) return undefined;
    let vivo = true;
    trasVistaLista(() => { if (vivo) setListo(true); });
    return () => { vivo = false; };
  }, [activo, listo]);
  return listo;
}

class Guarda extends React.Component {
  constructor(props) { super(props); this.state = { fallo: false }; }
  static getDerivedStateFromError() { return { fallo: true }; }
  componentDidCatch(err) {
    console.warn('[lazyOverlay] no se pudo cargar', this.props.nombre, err?.message || err);
    this.props.onFallo?.();
  }
  render() { return this.state.fallo ? (this.props.respaldo ?? null) : this.props.children; }
}

/**
 * Componente cargado a demanda con la misma API que el original.
 *
 * @param loader   () => import('…')
 * @param nombre   export con nombre a usar (default si se omite)
 * @param opciones.cuando  'open' (por defecto: se monta la primera vez que
 *                 `props.open` es verdadero y ya no se desmonta), 'idle' (tras
 *                 el primer pintado) o 'siempre'.
 * @param opciones.precalentar  false para no bajarlo en segundo plano (piezas
 *                 de otro rubro que un build farmacia nunca pinta).
 * Prop `respaldo` (opcional, no llega al componente): elemento que se pinta
 * mientras baja el chunk o si no se pudo bajar (p. ej. el título en lugar de
 * las migas).
 */
export function lazyOverlay(loader, nombre, { cuando = 'open', precalentar: calentar = true } = {}) {
  const crear = () => lazy(() => loader().then((m) => ({ default: nombre ? m[nombre] : m.default })));
  let Perezoso = crear();
  if (calentar) precalentar(loader);

  function Overlay(props) {
    const abierto = cuando === 'open' ? !!props.open : true;
    const [montado, setMontado] = useState(abierto);
    const [intento, setIntento] = useState(0);
    const fallo = useRef(false);
    const previo = useRef(abierto);
    const tras = useTrasPintar(cuando === 'idle');

    useEffect(() => {
      if (abierto && !montado) setMontado(true);
      // Reabrir después de un fallo de red: chunk y guarda nuevos.
      if (abierto && !previo.current && fallo.current) {
        fallo.current = false;
        Perezoso = crear();
        setIntento((n) => n + 1);
      }
      previo.current = abierto;
    }, [abierto, montado]);

    // Piezas sin `open` (lanzador del chatbot): si su chunk falló sin red, se
    // reintenta al volver la conexión.
    useEffect(() => {
      if (cuando === 'open') return undefined;
      const reintentar = () => {
        if (!fallo.current) return;
        fallo.current = false;
        Perezoso = crear();
        setIntento((n) => n + 1);
      };
      window.addEventListener('online', reintentar);
      return () => window.removeEventListener('online', reintentar);
    }, []);

    if (cuando === 'open' && !(montado || abierto)) return null;
    if (cuando === 'idle' && !tras) return null;
    // `respaldo`: lo que se pinta mientras llega el chunk (o si no llega).
    const { respaldo = null, ...resto } = props;
    return (
      <Guarda key={intento} nombre={nombre} respaldo={respaldo} onFallo={() => { fallo.current = true; }}>
        <Suspense fallback={respaldo}>
          <Perezoso {...resto} />
        </Suspense>
      </Guarda>
    );
  }
  Overlay.displayName = `Perezoso(${nombre || 'default'})`;
  Overlay.precargar = loader;
  return Overlay;
}
