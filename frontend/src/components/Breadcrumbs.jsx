// ══════════════════════════════════════════════════════════════════════════
// Migas de pan de la barra superior (solo en rutas de detalle: catalog/123,
// /creditos/cliente/7…) y los ganchos de ruta que usan.
//
// Salieron de core/armazon.jsx (plan de rendimiento, entrada JS): la barra las
// monta con `lazyOverlay` cuando la ruta lleva id, con el título de la
// pantalla como respaldo mientras llega el chunk. Están en el núcleo perezoso
// de pjg-assets.json (precache del SW) y se precalientan tras la vista de
// aterrizaje. core/shared.jsx las re-exporta para las vistas y las pruebas.
// ══════════════════════════════════════════════════════════════════════════
import React, { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { readRouteString, subscribeRoute, splitRoute } from '../core/router.js';
import { getRouteDetailLabels, subscribeRouteDetailLabels } from '../core/microRouter.js';
import { BUSINESS_BRANDING, BUILD_BUSINESS_MODE } from '../core/businessMode.js';
import { getActiveVertical } from '../verticals/index.js';
import { ROUTE_SEGMENT_LABELS } from '../config/navigation.js';
import { asArray } from '../lib/format.js';


// ── matchPathTemplate: compara /creditos/cliente/7 contra /creditos/cliente/:id
// Retorna params extraídos ({ id: '7' }) si coincide, o null.
function matchPathTemplate(concrete, template) {
  const cSegs = concrete.split('/').filter(Boolean);
  const tSegs = template.split('/').filter(Boolean);
  if (cSegs.length !== tSegs.length) return null;
  const params = {};
  for (let i = 0; i < cSegs.length; i++) {
    if (tSegs[i].startsWith(':')) {
      params[tSegs[i].slice(1)] = cSegs[i];
    } else if (tSegs[i] !== cSegs[i]) {
      return null;
    }
  }
  return params;
}

// Resuelve un basePath contra el vertical: intenta exact match, luego
// template matching (/creditos/cliente/7 → /creditos/cliente/:id).
function resolveRoutePath(vertical, basePath) {
  // 1) Exact match
  if (vertical.viewForPath(basePath)) return basePath;
  // 2) Template match: buscar en __viewByPath un template que encaje
  if (vertical.__viewByPath) {
    for (const [tpl] of vertical.__viewByPath) {
      if (tpl.includes(':')) {
        const m = matchPathTemplate(basePath, tpl);
        if (m) return tpl; // retorna el template como canonical path
      }
    }
  }
  // 3) Fallback via viewFor → pathFor
  return vertical.pathFor(vertical.viewFor(basePath)) || null;
}

// Extrae params del basePath contra un template path (p.ej. '7' → {id:'7'}).
function extractParams(concrete, template) {
  const m = matchPathTemplate(concrete, template);
  return m || {};
}

// ── useRoute: info de la ruta actual para las vistas ──────────────────────
// Expone path, params, depth y parent derivados del hash y del vertical
// activo. Las vistas lo usan para «Volver» y migas sin hardcodear.
// (PLAN_RUTAS_JERARQUICAS — etapas 1-4)
function useRoute() {
  const compute = () => {
    const vertical = getActiveVertical();
    const { base, params } = splitRoute(readRouteString());
    // Los verticales jerárquicos declaran paths con barra inicial; en modo
    // path la URL llega sin ella. Se prueban ambas formas.
    const resolvedPath = resolveRoutePath(vertical, base)
      || (base && !base.startsWith('/') ? resolveRoutePath(vertical, '/' + base) : null);
    const concrete = resolvedPath && !base.startsWith('/') && resolvedPath.startsWith('/') ? '/' + base : base;
    const templateParams = resolvedPath ? extractParams(concrete, resolvedPath) : {};
    Object.assign(params, templateParams);
    const segs = (resolvedPath || '').split('/').filter(Boolean);
    const depth = segs.length;
    const parent = vertical.parentFor(resolvedPath) || (depth > 1 ? '/' + segs.slice(0, -1).join('/') : null);
    const parentView = parent ? vertical.viewForPath(parent) : null;
    return { path: resolvedPath || null, params, depth, parent, parentView };
  };
  const [routeInfo, setRouteInfo] = useState(compute);
  useEffect(() => subscribeRoute(() => setRouteInfo(compute())), []); // eslint-disable-line react-hooks/exhaustive-deps
  return routeInfo;
}

// ── useBreadcrumbSubtitle: subtítulo dinámico para el último segmento ──
// Las vistas dispatchean un CustomEvent "breadcrumbs:subtitle" con
// { text, view } cuando quieren mostrar información adicional en el
// breadcrumb (p.ej. el nombre del cliente en /creditos/cliente/:id).
// Al desmontar, limpiar el subtitle pasando null.
function useBreadcrumbSubtitle() {
  const [sub, setSub] = useState(null);
  useEffect(() => {
    const handler = (e) => setSub(e.detail || null);
    window.addEventListener('breadcrumbs:subtitle', handler);
    return () => window.removeEventListener('breadcrumbs:subtitle', handler);
  }, []);
  return sub;
}


/* ══════════════════════════════
   BREADCRUMBS
══════════════════════════════ */
function Breadcrumbs({ view, setView, routeParams }) {
  const V = getActiveVertical();
  const route = useRoute();
  const subtitle = useBreadcrumbSubtitle();
  // Etiquetas de detalle registradas por las vistas (setRouteDetailLabel):
  // 'catalog/123' → «Paracetamol 500 mg». Sin etiqueta se usa el diccionario
  // de segmentos (nuevo, historial…) o el id crudo.
  const detailLabels = useSyncExternalStore(subscribeRouteDetailLabels, getRouteDetailLabels, getRouteDetailLabels);
  const appName = V.branding?.appName || BUSINESS_BRANDING[BUILD_BUSINESS_MODE]?.appName || 'JMD Salud';

  // Build navItem lookup: id → item
  const allItems = useMemo(() => {
    const map = new Map();
    for (const n of asArray(V.navItems))  map.set(n.id, n);
    for (const r of asArray(V.reportsSubmenu)) map.set(r.id, r);
    return map;
  }, [V]);

  // ── Hierarchical routes (frigorífico): derive breadcrumb from path segments ──
  if (route?.path && setView) {
    const segs = route.path.split('/').filter(Boolean);
    const crumbs = [{ label: appName }];
    // Find the reports host item (e.g. fg_reports with isReportsMenu)
    const reportsHost = asArray(V.navItems).find(n => n.isReportsMenu);
    let partial = '';
    for (let i = 0; i < segs.length; i++) {
      const seg = segs[i];
      if (seg === ':id' || /^\d+$/.test(seg)) continue; // skip param placeholders & numeric ids
      partial += '/' + seg;
      // Try to find a navItem with this exact path
      const navMatch = asArray(V.navItems).find(n => n.path === partial && !n.detail);
      if (navMatch) {
        const isLast = i === segs.length - 1;
        crumbs.push({
          label: `${navMatch.icon} ${navMatch.label}`,
          view: navMatch.view || navMatch.id,
          clickable: !isLast,
        });
        continue;
      }
      // Reports submenu item
      const repMatch = asArray(V.reportsSubmenu).find(r => r.path === partial);
      if (repMatch) {
        // Insert the reports host if not already present
        if (reportsHost && !crumbs.find(c => c.view === (reportsHost.view || reportsHost.id))) {
          crumbs.push({
            label: `${reportsHost.icon} ${reportsHost.label}`,
            view: reportsHost.view || reportsHost.id,
            clickable: true,
          });
        }
        const isLast = i === segs.length - 1;
        crumbs.push({
          label: `${repMatch.icon} ${repMatch.label}`,
          view: repMatch.view || repMatch.id,
          clickable: !isLast,
        });
        continue;
      }
    }
    // If crumbs only has appName (e.g. a path we couldn't resolve), fall through to flat
    if (crumbs.length > 1) {
      // Subtítulo dinámico: la vista puede inyectar texto extra (p.ej. nombre del
      // cliente) para que aparezca como último segmento del breadcrumb.
      const showSub = subtitle?.text && crumbs.length >= 2;
      const animKey = route.path + (subtitle?.text || '');
      return (
        <nav className="breadcrumbs" aria-label="Ubicación" key={animKey}>
          {crumbs.map((c, i) => (
            <React.Fragment key={i}>
              {i > 0 && <span className="bc-sep bc-anim">›</span>}
              {c.clickable ? (
                <button className="bc-part bc-link bc-anim" onClick={() => setView(c.view)}>
                  {c.label}
                </button>
              ) : (
                <span className={`bc-part bc-anim${i === crumbs.length - 1 && !showSub ? ' bc-current' : ''}`}>
                  {c.label}
                </span>
              )}
            </React.Fragment>
          ))}
          {showSub && (
            <><span className="bc-sep bc-anim">›</span><span className="bc-part bc-current bc-anim">{subtitle.text}</span></>
          )}
        </nav>
      );
    }
  }

  // ── Flat fallback (non-hierarchical verticals or unresolvable paths) ──
  const current = allItems.get(view);
  if (!current) return null;
  // Migas de detalle/pestaña a partir de la ruta: 'catalog/123' → Productos ›
  // «Paracetamol»; 'cash/historial' → Caja › Historial. Con detalle, la miga
  // de la vista se vuelve clic (vuelve al listado / pestaña inicial).
  const logical = V.viewFor ? V.viewFor(view) : view;
  // Un reporte del submenú no tiene grupo propio: su «grupo» es el acceso
  // Reportes del sidebar (clic → vuelve al índice de reportes).
  const reportsHostFlat = !current.group ? asArray(V.navItems).find(n => n.isReportsMenu) : null;
  const detalle = [];
  const segId = routeParams?.id !== undefined && routeParams?.id !== null && routeParams?.id !== '' ? String(routeParams.id) : '';
  const segSub = segId && routeParams?.subId !== undefined && routeParams?.subId !== null && routeParams?.subId !== '' ? String(routeParams.subId) : '';
  const etiqueta = (seg, key) => detailLabels[key] || detailLabels[`${logical}/${seg}`]
    || ROUTE_SEGMENT_LABELS[seg] || (/^\d+$/.test(seg) ? `#${seg}` : seg);
  if (segId) detalle.push({ key: `${view}/${segId}`, label: etiqueta(segId, `${view}/${segId}`), params: { id: segId } });
  if (segSub) detalle.push({ key: `${view}/${segId}/${segSub}`, label: etiqueta(segSub, `${view}/${segId}/${segSub}`), params: { id: segId, subId: segSub } });
  const conDetalle = detalle.length > 0 && typeof setView === 'function';
  // Vista de DETALLE (detail:true) con padre declarado: la miga del padre es
  // clic (vuelve al listado) y la de la vista solo si hay algo más adentro.
  // Sin esto, clicar «Detalle de crédito» abría la ficha SIN id (vacía).
  const parentItem = current.detail && current.parent ? (allItems.get(current.parent) || allItems.get(V.uriFor ? V.uriFor(current.parent) : current.parent)) : null;
  const animKey = view + (segId ? `/${segId}` : '') + (segSub ? `/${segSub}` : '') + (subtitle?.text || '');
  return (
    <nav className="breadcrumbs" aria-label="Ubicación" key={animKey}>
      <span className="bc-part bc-home bc-anim">{appName}</span>
      <span className="bc-sep bc-anim">›</span>
      {current.group ? (
        <span className="bc-part bc-group bc-anim">{current.group}</span>
      ) : reportsHostFlat && typeof setView === 'function' ? (
        <button className="bc-part bc-link bc-anim" onClick={() => setView(reportsHostFlat.view || reportsHostFlat.id)}>{reportsHostFlat.icon} {reportsHostFlat.label}</button>
      ) : (
        <span className="bc-part bc-group bc-anim">{reportsHostFlat?.label || 'Reportes'}</span>
      )}
      <span className="bc-sep bc-anim">›</span>
      {parentItem && typeof setView === 'function' && (
        <><button className="bc-part bc-link bc-anim" onClick={() => setView(parentItem.view || parentItem.id)}>{parentItem.icon} {parentItem.label}</button><span className="bc-sep bc-anim">›</span></>
      )}
      {conDetalle && !current.detail ? (
        <button className="bc-part bc-link bc-anim" onClick={() => setView(view)}>{current.icon} {current.label}</button>
      ) : conDetalle && current.detail && segSub ? (
        <button className="bc-part bc-link bc-anim" onClick={() => setView(view, { id: segId })}>{current.icon} {current.label}</button>
      ) : (
        <span className={`bc-part bc-anim${conDetalle ? '' : ' bc-current'}`}>{current.icon} {current.label}</span>
      )}
      {detalle.map((d, i) => {
        const esUltimo = i === detalle.length - 1;
        return (
          <React.Fragment key={d.key}>
            <span className="bc-sep bc-anim">›</span>
            {esUltimo ? (
              <span className="bc-part bc-current bc-anim">{d.label}</span>
            ) : (
              <button className="bc-part bc-link bc-anim" onClick={() => setView(view, d.params)}>{d.label}</button>
            )}
          </React.Fragment>
        );
      })}
      {subtitle?.text && detalle.length === 0 && (
        <><span className="bc-sep bc-anim">›</span><span className="bc-part bc-current bc-anim">{subtitle.text}</span></>
      )}
    </nav>
  );
}

export { Breadcrumbs, useRoute, useBreadcrumbSubtitle, matchPathTemplate, resolveRoutePath, extractParams };
