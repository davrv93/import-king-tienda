import React, { useSyncExternalStore } from 'react';
import { MICRO_MODE } from '../core/microMode.js';
import { NAV_ITEMS } from '../config/navigation.js';
import {
  buildHash,
  getRouteDetailLabels,
  subscribeRouteDetailLabels,
} from '../core/microRouter.js';

/* ════════════════════════════════════════════════════════════════════════════
 * MicroBreadcrumbs — migas de pan del build MICRO.
 *
 * Una sola línea, discreta, arriba del contenido:
 *   Inicio › Ventas › NV01-000123
 *
 * · Los ancestros son clicables y navegan a SU hash (#pos, #sales), así que
 *   heredan permisos y comportamiento del navigate() de siempre.
 * · El nombre del módulo sale de NAV_ITEMS (en micro, NAV_ITEMS *es* la lista
 *   MICRO_NAV_DEFS de config/navigation.js — mismas etiquetas del sidebar).
 * · El último tramo (detalle) pinta el id crudo de la ruta, salvo que la
 *   vista lo haya mejorado con setRouteDetailLabel('sales/123', 'NV01-…').
 * · NO se pinta en #pos (pantalla de trabajo) ni en vistas fuera de la nav
 *   micro; App.jsx además solo lo monta cuando MICRO_MODE.
 * ══════════════════════════════════════════════════════════════════════════ */

const CSS = `
.mbc { display: flex; align-items: center; gap: 7px; flex-wrap: wrap;
  margin: 0 0 12px; padding: 7px 13px;
  background: var(--panel); border: 1px solid var(--line); border-radius: 10px;
  font-size: 12px; line-height: 1.25; min-height: 0; }
.mbc a { color: var(--muted); text-decoration: none; font-weight: 650; cursor: pointer;
  border-radius: 6px; padding: 1px 2px; }
.mbc a:hover { color: var(--primary); text-decoration: underline; }
.mbc a:focus-visible { outline: 2px solid var(--primary); outline-offset: 1px; }
.mbc-sep { color: var(--muted-2); user-select: none; font-size: 11px; }
.mbc-cur { color: var(--text); font-weight: 750; }
.mbc-cur.is-detail { font-variant-numeric: tabular-nums; }
`;

// «Inicio» del micro: el primer módulo de la nav (hoy el dashboard). Es a
// donde cae safeView cuando no hay vista permitida, así que nunca 404ea.
const HOME_ID = NAV_ITEMS[0]?.id || 'pos';
const HOME_LABEL = 'Inicio';
// El POS es pantalla de trabajo: nunca lleva migas. Va aparte de HOME_ID
// porque el primer ítem del menú cambió (antes era `pos`, ahora `dashboard`)
// y colgar la exclusión del orden del menú la dejó sin efecto.
const SIN_MIGAS = new Set([HOME_ID, 'pos']);

export function MicroBreadcrumbs({ view, routeParams, navigate }) {
  // Suscripción a las etiquetas de detalle (setRouteDetailLabel desde las
  // vistas). Snapshot inmutable → useSyncExternalStore repinta solo al set.
  const labels = useSyncExternalStore(subscribeRouteDetailLabels, getRouteDetailLabels);

  if (!MICRO_MODE) return null;
  const item = NAV_ITEMS.find((n) => n.id === view);
  // Fuera de la nav micro (o en Inicio y en el POS, pantalla de trabajo): nada.
  if (!item || SIN_MIGAS.has(view)) return null;

  const detailId = routeParams?.id;
  const detailLabel = detailId != null && detailId !== ''
    ? labels[`${view}/${detailId}`] || String(detailId)
    : null;

  const go = (id) => (e) => {
    e.preventDefault();
    navigate?.(id);
  };

  return (
    <nav className="mbc" aria-label="Ruta de navegación">
      <style>{CSS}</style>
      <a href={buildHash(HOME_ID)} onClick={go(HOME_ID)}>{HOME_LABEL}</a>
      <span className="mbc-sep" aria-hidden="true">›</span>
      {detailLabel ? (
        <>
          {/* Con detalle abierto, el módulo también es ancestro clicable */}
          <a href={buildHash(view)} onClick={go(view)}>{item.label}</a>
          <span className="mbc-sep" aria-hidden="true">›</span>
          <span className="mbc-cur is-detail" aria-current="page">{detailLabel}</span>
        </>
      ) : (
        <span className="mbc-cur" aria-current="page">{item.label}</span>
      )}
    </nav>
  );
}
