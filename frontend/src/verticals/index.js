import { FARMACIA } from './farmacia.js';
import { MARKET } from './market.js';
import { FRIGORIFICO } from './frigorifico.js';
import { SERVICIO } from './servicio.js';
import { PERFUMERIA } from './perfumeria.js';
import { BUILD_BUSINESS_MODE } from '../core/businessMode.js';

// ══════════════════════════════════════════════════════════════════════════
// Registro de VERTICALES (rubros). Un vertical declara TODO lo que cambia
// entre rubros: sidebar (con URIs propias), presentaciones de venta,
// capacidades y asistente. Los componentes consultan el vertical activo en
// vez de encadenar condicionales por rubro — para agregar un rubro nuevo
// (ferretería, librería…) basta con crear su módulo y registrarlo aquí.
// Es el espejo frontend de app/Domain/BusinessProfiles del backend.
// ══════════════════════════════════════════════════════════════════════════

// La CLAVE es el valor de companies.business_type, no el nombre comercial del
// cliente: INNOMAX se registra como 'servicio' porque eso es lo que trae su
// empresa (id 2) en el login. Registrarlo como 'innomax' habría dejado el
// vertical inerte —getActiveVertical() no lo encontraría y caería a farmacia—
// y además obligaría a un vertical por cliente en vez de uno por rubro.
export const VERTICALS = { farmacia: FARMACIA, market: MARKET, frigorifico: FRIGORIFICO, servicio: SERVICIO, perfumeria: PERFUMERIA };

// Deriva el parent de un path: /creditos/cliente/:id → /creditos.
//
// Sube por los ancestros hasta dar con uno que sea una RUTA DECLARADA. No
// alcanza con quitar el último segmento: eso daba '/creditos/cliente', que no
// existe como pantalla, y el «Volver» habría apuntado a la nada. El padre útil
// es el ancestro más cercano que se pueda abrir de verdad.
function deriveParent(p, pathsDeclarados) {
  if (!p || !p.includes(':')) return null;
  const segs = p.split('/');
  while (segs.length > 1) {
    segs.pop();
    const candidato = segs.length <= 1 ? '/' : segs.join('/');
    if (!pathsDeclarados || pathsDeclarados.has(candidato)) return candidato;
  }
  return '/';
}

function finalize(v) {
  // Índices derivados (una sola vez por vertical)
  if (!v.__viewByUri) {
    // navItems primero, reportsSubmenu después: si un view lógico aparece
    // en ambos (p.ej. creditos_hub), navItem gana — es el acceso principal.
    const allItems = [...v.navItems, ...v.reportsSubmenu];
    v.__viewByUri = new Map(allItems.map(i => [i.id, i.view || i.id]));
    // reportsSubmenu primero, navItems después: navItems sobrescribe,
    // garantizando que uriFor('creditos_hub') → 'fg_creditos' (nav),
    // no 'fg_rep_creditos' (reporte).
    v.__uriByView = new Map([...v.reportsSubmenu, ...v.navItems].map(i => [i.view || i.id, i.id]));
    // URI del vertical → vista lógica que renderiza el router
    v.viewFor = (id) => v.__viewByUri.get(id) || id;
    // vista lógica → URI del vertical (para setView('pos') desde las vistas)
    v.uriFor = (view) => v.__uriByView.get(view) || view;

    // ── Rutas jerárquicas (PLAN_RUTAS_JERARQUICAS) ──────────────────────
    // Solo se activa si al menos un ítem tiene `path` (frigorífico lo
    // declara; los demás verticales quedan sin cambios).
    const withPath = allItems.filter(i => i.path);
    if (withPath.length) {
      // reportsSubmenu primero, navItems después: navItems sobrescribe,
      // garantizando que pathFor('creditos_hub') → '/creditos' (nav).
      v.__pathByView = new Map([...v.reportsSubmenu, ...v.navItems].filter(i => i.path).map(i => [i.view || i.id, i.path]));
      v.__viewByPath = new Map(withPath.map(i => [i.path, i.view || i.id]));
      // Derivar parent para paths con :param (/creditos/cliente/:id → /creditos)
      v.__parentByPath = new Map();
      const pathsDeclarados = new Set(withPath.map(i => i.path));
      for (const item of withPath) {
        const parent = deriveParent(item.path, pathsDeclarados);
        if (parent) v.__parentByPath.set(item.path, parent);
      }
      // view lógico → parent path (para "Volver" derivado)
      v.__parentByView = new Map();
      for (const item of withPath) {
        const parent = v.__parentByPath.get(item.path);
        if (parent) v.__parentByView.set(item.view || item.id, parent);
      }
    }
    // Patrones con :param, partidos en segmentos una sola vez. Se ordenan por
    // cantidad de segmentos LITERALES (desc) para que, si dos patrones encajan,
    // gane el más específico.
    v.__patterns = withPath
      .filter(i => i.path.includes(':'))
      .map(i => ({ segs: i.path.split('/'), view: i.view || i.id, path: i.path }))
      .sort((a, b) => b.segs.filter(x => !x.startsWith(':')).length
                    - a.segs.filter(x => !x.startsWith(':')).length);

    // pathFor('creditos_hub') → '/creditos'  (solo si el vertical tiene paths)
    v.pathFor = (view) => v.__pathByView?.get(view) || null;

    // matchPath('/creditos/cliente/2')
    //   → { view:'credito_cliente_detalle', params:{id:'2'}, path:'/creditos/cliente/:id' }
    // Primero coincidencia exacta (la mayoría de las rutas no llevan parámetro);
    // si no, compara segmento a segmento. Sin esto, /creditos/cliente/2 no
    // encontraba nada —la clave guardada es el patrón literal— y el router caía
    // al home (detectado el 22/08/2026).
    v.matchPath = (path) => {
      if (!path || !v.__viewByPath) return null;
      const exact = v.__viewByPath.get(path);
      if (exact) return { view: exact, params: {}, path };
      const segs = String(path).split('/');
      for (const pat of (v.__patterns || [])) {
        if (pat.segs.length !== segs.length) continue;
        const params = {};
        let ok = true;
        for (let i = 0; i < pat.segs.length; i++) {
          const ps = pat.segs[i];
          if (ps.startsWith(':')) {
            // Un parámetro vacío no cuenta: /creditos/cliente/ no debe abrir
            // el detalle "de nadie".
            if (!segs[i]) { ok = false; break; }
            params[ps.slice(1)] = decodeURIComponent(segs[i]);
          } else if (ps !== segs[i]) { ok = false; break; }
        }
        if (ok) return { view: pat.view, params, path: pat.path };
      }
      return null;
    };

    // viewForPath('/creditos/cliente/2') → 'credito_cliente_detalle'
    v.viewForPath = (path) => v.matchPath(path)?.view || null;
    // parentFor('/creditos/cliente/2') → '/creditos' (resuelve por patrón)
    v.parentFor = (path) => {
      if (!path) return null;
      const directo = v.__parentByPath?.get(path);
      if (directo) return directo;
      const hit = v.matchPath(path);
      return hit ? (v.__parentByPath?.get(hit.path) || null) : null;
    };
    // parentViewFor('credito_cliente_detalle') → '/creditos'
    v.parentViewFor = (view) => v.__parentByView?.get(view) || null;
    // ¿Este vertical usa rutas jerárquicas?
    v.hasHierarchicalRoutes = !!v.__pathByView;

    // Canónico de presentación desde texto libre, según aliases del rubro
    v.presentation.canonicalize = (raw) => {
      const text = String(raw || '').normalize('NFD').replace(/[̀-ͯ]/g, '');
      const hit = v.presentation.aliases.find(([re]) => re.test(text));
      return hit ? hit[1] : v.presentation.baseMode;
    };
  }
  return v;
}

// Vertical activo: el rubro del build (VITE_BUSINESS_MODE) con override por
// empresa (companies.business_type que el backend devuelve en el login).
// Fallback cuando NADIE pasa la empresa: la empresa ACTIVA del espejo
// localStorage (mismas claves que loadCompanies/loadActiveCompanyId de
// shared.jsx — replicadas aquí a propósito para no crear el ciclo de
// imports shared ↔ verticals). Sin esto, el sidebar/AppShell (que llaman
// getActiveVertical() sin argumento) caían SIEMPRE al vertical del BUILD:
// una empresa frigorífico en un build farmacia veía el menú de farmacia y
// cada clic rebotaba por allowedViews (bug Frío Sur local, 24/08/2026).
// En builds dedicados (VITE_BUSINESS_MODE) no cambia nada: el espejo trae
// la misma empresa del build.
let _mirrorCache = { raw: null, id: null, company: null };
function companyFromMirror() {
  try {
    const raw = localStorage.getItem('eule_companies_v1') || '[]';
    const rawId = localStorage.getItem('eule_active_company_v1') || '';
    if (_mirrorCache.raw === raw && _mirrorCache.id === rawId) return _mirrorCache.company;
    const list = JSON.parse(raw);
    const id = String(rawId).replace(/^"|"$/g, '');
    const company = Array.isArray(list)
      ? (list.find((c) => String(c?.id) === id) || list[0] || null)
      : null;
    _mirrorCache = { raw, id: rawId, company };
    return company;
  } catch { return null; }
}

export function getActiveVertical(company = null) {
  const c = company || companyFromMirror();
  const fromCompany = (c?.businessType || c?.business_type || '').toLowerCase();
  return finalize(VERTICALS[fromCompany] || VERTICALS[BUILD_BUSINESS_MODE] || FARMACIA);
}

// Todas las URIs conocidas por cualquier vertical (para el router de hash).
export function allVerticalRouteIds() {
  return Object.values(VERTICALS).flatMap(v => [
    ...v.navItems.map(i => i.id),
    ...v.reportsSubmenu.map(i => i.id),
  ]);
}
