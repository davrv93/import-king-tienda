// ══════════════════════════════════════════════════════════════════════════
// BranchSwitcher — selector de SUCURSAL activa (multi-sucursal, FASE 2).
//
// Dos piezas:
//   · <BranchSwitcher/>  → píldora del topbar, al lado del CompanySwitcher.
//     Solo se monta si la empresa tiene >1 sucursal ACTIVA; con 0-1 el flujo
//     es exactamente el de siempre (cero UI nueva).
//   · <BranchGateModal/> → pregunta «¿A qué sucursal ingresas?» tras el login
//     (una vez por sesión, o al cambiar de empresa). No bloquea: puede
//     posponerse y en ese caso el backend usa la sucursal default.
//
// La sucursal elegida vive en localStorage/sessionStorage y apiFetch la manda
// como header X-Branch-Id en cada request (ver shared.jsx). Al cambiarla se
// emite branch:changed; App.jsx recarga la vista activa.
// ══════════════════════════════════════════════════════════════════════════

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import NavIcon from './NavIcon.jsx';
import { useCierreDeMenu } from './useCierreDeMenu.js';
import { apiFetch, BRANCH_ALL, Button, getActiveBranchId, setActiveBranchId } from '../core/armazon.jsx';

const BRANCH_GATE_SEEN_KEY = 'pjg_branch_gate_seen';

/** Sucursales activas de la empresa del usuario autenticado ([] si no hay). */
export async function fetchActiveBranches() {
  try {
    const me = await apiFetch('/auth/me');
    return Array.isArray(me?.branches) ? me.branches : [];
  } catch {
    return [];
  }
}

/* ── Selector de la barra superior (misma familia visual que CompanySwitcher) ── */

export function BranchSwitcher({ branches, activeBranchId, onSwitch }) {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  const cerrar = useCallback(() => setOpen(false), []);
  useCierreDeMenu(ref, open, cerrar);
  const consolidada = activeBranchId === BRANCH_ALL;
  const active = branches.find(b => b.id === activeBranchId) || null;
  // Sin elección (null) el backend trabaja sobre la sucursal PRINCIPAL. La
  // píldora tiene que decir eso y no «Todas», que era mentira: el usuario leía
  // consolidado donde el servidor estaba filtrando por un solo local.
  const porDefecto = branches.find(b => b.is_default) || branches[0] || null;
  const mostrada = consolidada ? null : (active || porDefecto);

  // Regla del módulo: sin sucursales (o solo una) NO existe el selector.
  if (!branches || branches.length < 2) return null;

  const nombre = consolidada ? 'Todas las sucursales' : (mostrada ? mostrada.name : 'Todas las sucursales');
  return (
    <div className="branch-switcher tb-ancla" ref={ref}>
      {/* `.company-pill` y `.company-dropdown-item` se quedan: qa-branch.mjs
          cambia de sucursal por esas clases. */}
      <button type="button" className="company-pill tb-ctx" aria-haspopup="menu" aria-expanded={open}
        onClick={() => setOpen(v => !v)}
        title={`Sucursal activa: ${nombre}${mostrada?.code ? ` (${mostrada.code})` : ''}. Filtra ventas, caja e inventario`}>
        <NavIcon name="store" size={15} className="tb-ctx-icono" />
        <span className="tb-ctx-txt">{nombre}</span>
        <NavIcon name="chevronDown" size={14} className="tb-caret" />
      </button>
      {open && (
        <div className="tb-menu" role="menu" aria-label="Cambiar sucursal">
          <div className="tb-menu-titulo">Cambiar sucursal</div>
          <button type="button" role="menuitemradio" aria-checked={consolidada}
            className={consolidada ? 'company-dropdown-item tb-menu-item is-on' : 'company-dropdown-item tb-menu-item'}
            onClick={() => { onSwitch(BRANCH_ALL); setOpen(false); }}>
            <span className="tb-menu-txt"><strong>Todas las sucursales</strong><small>Vista consolidada</small></span>
            {consolidada && <NavIcon name="check" size={16} className="tb-menu-check" />}
          </button>
          {branches.map(b => (
            <button key={b.id} type="button" role="menuitemradio" aria-checked={b.id === activeBranchId}
              className={b.id === activeBranchId ? 'company-dropdown-item tb-menu-item is-on' : 'company-dropdown-item tb-menu-item'}
              onClick={() => { onSwitch(b.id); setOpen(false); }}>
              <span className="tb-menu-txt">
                <strong>{b.name}</strong>
                <small>{b.code}{b.is_default ? ' · principal' : ''}</small>
              </span>
              {b.id === activeBranchId && <NavIcon name="check" size={16} className="tb-menu-check" />}
            </button>
          ))}
          <div className="tb-menu-pie">Filtra ventas, caja y stock por local.</div>
        </div>
      )}
    </div>
  );
}

/* ── Modal post-login: ¿a qué sucursal ingresas? ───────────────────────────
   Vive en components/BranchGateModal.jsx (fuera de la entrada: solo sale tras
   el login en empresas con más de una sucursal). App.jsx lo monta perezoso. */

/* ── Hook que orquesta ambos (lo usa App.jsx) ─────────────────────────────── */
/**
 * useBranchGate({ enabled, auth, companyChangedAt }) → {
 *   branches, activeBranchId, switchBranch, gateProps|gateProps:null
 * }
 *
 *  · enabled: true solo en sesiones autenticadas (App ya lo sabe).
 *  · Carga las branches al entrar y cuando cambia la empresa.
 *  · El modal aparece si hay >1 sucursal y en esta SESIÓN de pestaña aún no se
 *    preguntó (sessionStorage — un F5 no lo vuelve a molestar).
 *  · switchBranch(id|null) persiste y emite branch:changed (App recarga).
 */
export function useBranchGate({ enabled, sessionKey }) {
  const [branches, setBranches] = useState([]);
  const [gateOpen, setGateOpen] = useState(false);

  // Cargar branches al autenticar / cambiar de empresa (sessionKey = companyId).
  // ── Retrocompat (empresas SIN sucursales en prod) ──
  // Al cambiar de empresa, la sucursal recordada de la empresa ANTERIOR puede
  // no existir en la nueva: el middleware respondería 403 a TODO. Regla:
  // branch_ids del usuario es null (= todas) o contiene el id guardado.
  // Si no cuadra, se descarta ANTES de que el usuario vea un solo error.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const list = enabled ? await fetchActiveBranches() : [];
      if (cancelled) return;
      setBranches(list);

      // Sanitizar la sucursal recordada contra la empresa/session actual.
      const current = getActiveBranchId();
      const idsDelUsuario = (typeof window !== 'undefined')
        ? window.__pjgUserBranchIds ?? null : null;
      if (current === BRANCH_ALL) {
        // El consolidado no es un id de la lista, así que la validación de
        // abajo lo descartaría siempre. Lo único que hay que comprobar es que
        // el usuario no esté acotado a sucursales concretas — si lo está, el
        // backend responde 403 y más vale descartarlo aquí que ver la pantalla
        // entera en rojo.
        const acotado = Array.isArray(idsDelUsuario) && idsDelUsuario.length > 0;
        if (acotado) setActiveBranchId(null);
      } else if (current) {
        const existe = list.some(b => b.id === current);
        const permitida = idsDelUsuario == null
          ? existe
          : (Array.isArray(idsDelUsuario) && idsDelUsuario.includes(current));
        if (!existe || !permitida) setActiveBranchId(null);
      }

      // Gate: >1 sucursal y aún no preguntado en esta pestaña.
      let seen = null;
      try { seen = sessionStorage.getItem(BRANCH_GATE_SEEN_KEY); } catch {}
      if (list.length > 1 && seen !== sessionKey) {
        setGateOpen(true);
        try { sessionStorage.setItem(BRANCH_GATE_SEEN_KEY, sessionKey || '1'); } catch {}
      }
    })();
    return () => { cancelled = true; };
  }, [enabled, sessionKey]);

  // Cambios desde otra pestaña (mismo truco del storage de auth): sincronizar.
  useEffect(() => {
    const onStorage = (e) => {
      if (e.key === 'pjg_branch_id') window.dispatchEvent(new CustomEvent('branch:changed'));
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  const switchBranch = useMemo(() => (id) => {
    setActiveBranchId(id);
  }, []);

  const gateProps = gateOpen && branches.length > 1 ? {
    branches,
    initialBranchId: getActiveBranchId(), // preselecciona la última usada
    onSelect: (b) => { setActiveBranchId(b.id); setGateOpen(false); },
    onPostpone: () => setGateOpen(false),
  } : null;

  return { branches, gateProps, switchBranch };
}

export default { BranchSwitcher, useBranchGate };
