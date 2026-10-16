// ══════════════════════════════════════════════════════════════════════════
// ETag de cada copia offline de apiFetch (plan O5).
//
// apiFetch guardaba en IndexedDB CADA GET correcto, también los que el
// servidor contestó 304 (nada cambió): el reporte del año son 3,6 MB y su
// `put` cuesta 25 ms de hilo principal a CPU 4×, en cada carga. Ahora se
// guarda el ETag junto a la copia: con él se manda `If-None-Match` y, si el
// servidor dice 304, se sirve la copia que ya está en IndexedDB y NO se
// reescribe nada.
//
// Las etiquetas viven en UNA sola entrada pequeña de IndexedDB (un mapa clave →
// etag), cargada una vez por pestaña: leer la fila entera de un reporte de
// 3,6 MB solo para saber su etag costaría más que lo que ahorra.
// ══════════════════════════════════════════════════════════════════════════
import { kvGet, kvSet } from './offlineStore.js';

export const ETAGS_KV_KEY = 'apietags:v1';
const MAXIMO = 400;
const ESPERA_ESCRITURA_MS = 1500;

let mapa = null;
let carga = null;
let temporizador = null;

export function cargarEtags(leer = kvGet) {
  if (mapa) return Promise.resolve(mapa);
  if (!carga) {
    carga = Promise.resolve()
      .then(() => leer(ETAGS_KV_KEY))
      .then((v) => { mapa = new Map(v && typeof v === 'object' ? Object.entries(v) : []); return mapa; })
      .catch(() => { mapa = new Map(); return mapa; });
  }
  return carga;
}

export function etagDe(clave) {
  return (mapa && mapa.get(clave)) || '';
}

export function guardarEtag(clave, etag, escribir = kvSet) {
  if (!clave) return;
  if (!mapa) mapa = new Map();
  const antes = mapa.get(clave) || '';
  if (antes === (etag || '')) return;
  mapa.delete(clave);
  if (etag) mapa.set(clave, etag);
  while (mapa.size > MAXIMO) mapa.delete(mapa.keys().next().value);
  if (temporizador) clearTimeout(temporizador);
  temporizador = setTimeout(() => {
    temporizador = null;
    Promise.resolve().then(() => escribir(ETAGS_KV_KEY, Object.fromEntries(mapa))).catch(() => {});
  }, ESPERA_ESCRITURA_MS);
}

/** Al cerrar sesión (kvClear ya borró IndexedDB) o en pruebas. */
export function olvidarEtags() {
  mapa = new Map();
  carga = null;
  if (temporizador) { clearTimeout(temporizador); temporizador = null; }
}

/** Solo pruebas. */
export function __reiniciarEtagsParaPruebas() {
  mapa = null; carga = null;
  if (temporizador) { clearTimeout(temporizador); temporizador = null; }
}
