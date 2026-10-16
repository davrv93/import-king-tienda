// ══════════════════════════════════════════════════════════════════════════
// Catálogo DIGEMID de principios activos (IFA) — a demanda.
//
// `data/digemidIfaCatalog.json` pesa ≈1,1 MB (≈190 kB gzip). Iba importado
// estático en ProductCatalogView y, como la vista se precarga en cada login,
// cada cajera lo bajaba aunque nunca abriera una ficha. Ahora Vite lo emite
// como archivo aparte (`assets/digemidIfaCatalog-<hash>.json`, caché inmutable)
// y se pide con fetch solo al abrir la ficha de un producto (alta o edición) en
// un rubro con DIGEMID.
//
// fetch y no import(): un import() dinámico que falla dispara
// `vite:preloadError`, y main.jsx lo toma por «hay una versión nueva» (banner
// de recarga). Sin red eso confundiría a la cajera; un fetch fallido solo deja
// el selector en modo IFA manual y se reintenta al volver a abrir la ficha.
// El service worker puede precachearlo por su ruta en /assets/.
// ══════════════════════════════════════════════════════════════════════════
import { useEffect, useState } from 'react';

const VACIO = Object.freeze([]);
let datos = null;
let promesa = null;

export const URL_CATALOGO_IFA = new URL('../data/digemidIfaCatalog.json', import.meta.url).href;

export function cargarCatalogoIfa() {
  if (datos) return Promise.resolve(datos);
  if (!promesa) {
    promesa = fetch(URL_CATALOGO_IFA, { credentials: 'same-origin' })
      .then((r) => {
        if (!r.ok) throw new Error(`catálogo DIGEMID: HTTP ${r.status}`);
        return r.json();
      })
      .then((filas) => {
        if (!Array.isArray(filas)) throw new Error('catálogo DIGEMID: formato inesperado');
        datos = filas;
        return datos;
      })
      .catch((err) => { promesa = null; throw err; });
  }
  return promesa;
}

/**
 * @param activo  true mientras la ficha que usa el selector IFA está abierta.
 * @returns {{ catalogo: object[], estado: 'espera'|'cargando'|'listo'|'error' }}
 */
export function useCatalogoIfa(activo) {
  const [catalogo, setCatalogo] = useState(datos || VACIO);
  const [estado, setEstado] = useState(datos ? 'listo' : 'espera');
  useEffect(() => {
    if (!activo) return undefined;
    if (datos) { setCatalogo(datos); setEstado('listo'); return undefined; }
    let vivo = true;
    setEstado('cargando');
    cargarCatalogoIfa()
      .then((filas) => { if (vivo) { setCatalogo(filas); setEstado('listo'); } })
      .catch(() => { if (vivo) setEstado('error'); });
    return () => { vivo = false; };
  }, [activo]);
  return { catalogo, estado };
}
