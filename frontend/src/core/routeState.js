// ══════════════════════════════════════════════════════════════════════════
// Estado de pantalla que vive en la URL (core/router.js):
//   · useRouteTab   → pestaña en un segmento ('cash/historial', 'users_roles/accesos',
//                     'credito_cliente_detalle/132/abonos' con param 'subId').
//   · useRouteQuery → filtros en el query string ('inventory?status=low&search=x').
// Ambos leen `routeParams` (lo que dice la URL) y escriben con `navigate`. Sin
// `navigate` (vista montada fuera del App, tests) se comportan como useState.
// La URL MANDA: F5, atrás/adelante y un enlace pegado restauran la pantalla.
// ══════════════════════════════════════════════════════════════════════════
import { useCallback, useEffect, useRef, useState } from 'react';

const POSICIONALES = ['id', 'subId'];
const vacio = (v) => v === undefined || v === null || String(v) === '';

/** Query actual de la ruta (sin id/subId), opcionalmente sin algunas claves. */
function queryActual(routeParams, excluir = []) {
  const q = {};
  for (const [k, v] of Object.entries(routeParams || {})) {
    if (POSICIONALES.includes(k) || excluir.includes(k) || vacio(v)) continue;
    q[k] = v;
  }
  return q;
}

/**
 * useRouteTab({ routeParams, navigate, view, tabs, defaultTab, param, fixedParams })
 *   view        id LÓGICO de la vista ('cash', 'creditos_hub')
 *   tabs        ids válidos (opcional; cualquier otro valor cae a defaultTab)
 *   defaultTab  pestaña inicial; NO se escribe en la URL ('cash' = monitoreo)
 *   param       'id' (pestaña de la vista) | 'subId' (pestaña dentro de un detalle)
 *   fixedParams params que deben conservarse al cambiar de pestaña (p.ej. { id: clienteId })
 * Devuelve [tab, setTab]. Cambiar de pestaña crea entrada de historial (atrás vuelve).
 */
export function useRouteTab({ routeParams, navigate, view, tabs, defaultTab, param = 'id', fixedParams, keepQuery = true }) {
  const puede = typeof navigate === 'function';
  const crudo = routeParams?.[param];
  const valido = !vacio(crudo) && (!tabs || tabs.includes(String(crudo))) ? String(crudo) : null;
  const [tab, setTabState] = useState(valido || defaultTab);

  useEffect(() => {
    if (!puede) return;
    const next = valido || defaultTab;
    setTabState((prev) => (prev === next ? prev : next));
  }, [valido, defaultTab, puede]);

  const rpRef = useRef(routeParams); rpRef.current = routeParams;
  const fixedRef = useRef(fixedParams); fixedRef.current = fixedParams;

  const setTab = useCallback((t) => {
    setTabState(t);
    if (!puede) return;
    const params = { ...(keepQuery ? queryActual(rpRef.current) : {}), ...(fixedRef.current || {}) };
    if (param === 'subId' && vacio(params.id) && !vacio(rpRef.current?.id)) params.id = rpRef.current.id;
    if (t !== defaultTab && !vacio(t)) params[param] = t; else delete params[param];
    if (vacio(params.id)) { delete params.id; delete params.subId; } // sin id no hay subId
    navigate(view, Object.keys(params).length ? params : undefined);
  }, [puede, navigate, view, param, defaultTab, keepQuery]);

  return [tab, setTab];
}

/**
 * useRouteQuery({ routeParams, navigate, view, defaults, keys })
 *   defaults  objeto con los filtros y su valor inicial; solo lo distinto del
 *             default va a la URL. `keys` limita qué claves se sincronizan
 *             (por defecto, todas las de `defaults`).
 * Devuelve [values, setValues]; setValues acepta objeto o función (como useState).
 * Escribe la URL con replace (filtrar no llena el historial) y conserva
 * id/subId y el resto del query.
 */
export function useRouteQuery({ routeParams, navigate, view, defaults = {}, keys, keepPositional = true }) {
  const puede = typeof navigate === 'function';
  const nombres = keys || Object.keys(defaults);
  const desdeRuta = (rp) => {
    const o = {};
    for (const k of nombres) if (!vacio(rp?.[k])) o[k] = rp[k];
    return o;
  };
  const [values, setValuesState] = useState(() => ({ ...defaults, ...desdeRuta(routeParams) }));
  const rpRef = useRef(routeParams); rpRef.current = routeParams;
  const valuesRef = useRef(values); valuesRef.current = values;
  const nombresKey = nombres.join(',');

  const setValues = useCallback((updater) => {
    const next = typeof updater === 'function' ? updater(valuesRef.current) : updater;
    valuesRef.current = next;
    setValuesState(next);
    if (!puede) return;
    const params = {};
    const rp = rpRef.current || {};
    if (keepPositional) {
      if (!vacio(rp.id)) params.id = rp.id;
      if (!vacio(rp.subId)) params.subId = rp.subId;
    }
    Object.assign(params, queryActual(rp, nombres));
    for (const k of nombres) {
      const v = next?.[k];
      if (vacio(v)) continue;
      if (String(v) === String(defaults[k] ?? '')) continue;
      params[k] = v;
    }
    navigate(view, Object.keys(params).length ? params : undefined, { replace: true });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [puede, navigate, view, keepPositional, nombresKey]);

  // Atrás/adelante o enlace pegado: la URL manda sobre el estado local.
  const routeKey = nombres.map((k) => `${k}=${routeParams?.[k] ?? ''}`).join('&');
  useEffect(() => {
    if (!puede) return;
    const next = { ...defaults, ...desdeRuta(rpRef.current) };
    const cur = valuesRef.current || {};
    const igual = nombres.every((k) => String(cur[k] ?? '') === String(next[k] ?? ''));
    if (!igual) { valuesRef.current = { ...cur, ...next }; setValuesState(valuesRef.current); }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [routeKey, puede]);

  return [values, setValues];
}
