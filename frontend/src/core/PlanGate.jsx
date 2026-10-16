/**
 * PlanGate — control de acceso a features según el plan de la botica.
 * Uso:
 *   <PlanGate feature="observatorio_precios">
 *     <ObservatorioView />
 *   </PlanGate>
 *
 *   // o en código:
 *   const { can } = usePlan();
 *   if (can('transferencias_locales')) { ... }
 */
import React, { createContext, useContext, useMemo } from 'react';

// ── Mapa canónico: feature → planes que la incluyen ───────────────────────────
const FEATURE_PLAN_MAP = {
  // Todas las features del Plan Emprendedor (base)
  sunat:                    ['emprendedor','ejecutivo','corporativo'],
  notas_credito_debito:     ['emprendedor','ejecutivo','corporativo'],
  cotizacion:               ['emprendedor','ejecutivo','corporativo'],
  presentacion_unidades:    ['emprendedor','ejecutivo','corporativo'],
  alertas_caducidad:        ['emprendedor','ejecutivo','corporativo'],
  alerta_receta:            ['emprendedor','ejecutivo','corporativo'],
  reportes_gestion:         ['emprendedor','ejecutivo','corporativo'],
  fidelizacion_descuentos:  ['emprendedor','ejecutivo','corporativo'],
  digemid_registro:         ['emprendedor','ejecutivo','corporativo'],
  multi_lotes:              ['emprendedor','ejecutivo','corporativo'],
  asistente_ia:             ['emprendedor','ejecutivo','corporativo'],
  alertas_digemid:          ['emprendedor','ejecutivo','corporativo'],
  registro_clientes:        ['emprendedor','ejecutivo','corporativo'],
  capacitacion_presencial:  ['emprendedor','ejecutivo','corporativo'],
  gestion_clientes:         ['emprendedor','ejecutivo','corporativo'],
  // Gestión de usuarios y roles: el cliente la tiene desde Ejecutivo. En el
  // plan Emprendedor la administra SOPORTE (ver esCuentaSoporte): la pantalla
  // existe en todas las instancias, pero solo la cuenta de soporte la abre.
  gestion_usuarios:         ['ejecutivo','corporativo'],

  // Solo Ejecutivo y Corporativo
  observatorio_precios:     ['ejecutivo','corporativo'],
  recargas_yape:            ['ejecutivo','corporativo'],
  transferencias_locales:   ['ejecutivo','corporativo'],
  guia_remision:            ['ejecutivo','corporativo'],
  cuentas_pagar:            ['ejecutivo','corporativo'],

  // Solo Corporativo
  cuentas_cobrar:           ['corporativo'],

  // Límites cuantitativos
  invoices_unlimited:       ['ejecutivo','corporativo'],
  users_6:                  ['ejecutivo','corporativo'],
  users_12:                 ['corporativo'],
};

// Cuentas del equipo de PJG que entran a asistir en cualquier instancia. Es la
// misma lista que el backend oculta de la tabla de usuarios
// (CompanyUserController::OCULTOS). Para ellas una función «no incluida en el
// plan» sigue abierta cuando la vista lo pide con esCuentaSoporte: el cliente
// no la ve, soporte sí la administra.
const CUENTAS_SOPORTE = ['pjgsoporte', 'davrv93@gmail.com', 'davrv93'];
export function esCuentaSoporte(user) {
  const correo = String(user?.email || '').trim().toLowerCase();
  return !!correo && CUENTAS_SOPORTE.includes(correo);
}

/**
 * El usuario de la sesión guardada, leído del almacenamiento.
 *
 * PlanProvider necesita saber QUIÉN está mirando para poder abrirle las
 * funciones de pago al equipo de PJG, pero hoy App.jsx solo le pasa el plan.
 * En vez de exigir un prop nuevo —y con él un cambio en App.jsx, que ahora
 * mismo está siendo editado por otra sesión— se lee la sesión de donde ya
 * vive. El prop `currentUser` se sigue aceptando y tiene prioridad, así que
 * el día que alguien lo pase, esto deja de usarse solo.
 *
 * Las dos claves son las mismas que usa core/shared.jsx. No se importa de ahí
 * a propósito: este módulo no depende de nada más que React, y conviene que
 * siga así.
 */
function usuarioDeLaSesion() {
  for (const [almacen, clave] of [
    [() => sessionStorage, 'pjg_oauth_session'],
    [() => localStorage, 'pjg_oauth_session_offline'],
  ]) {
    try {
      const crudo = almacen().getItem(clave);
      if (!crudo) continue;
      const sesion = JSON.parse(crudo);
      if (sesion?.user) return sesion.user;
    } catch {
      // Navegador con el almacenamiento bloqueado, o un JSON a medias: se
      // pasa a la siguiente. Nunca debe reventar el render por esto.
    }
  }
  return null;
}

// Límites por plan
const PLAN_LIMITS = {
  emprendedor:  { maxUsers: 3,  maxInvoicesMonth: 300 },
  ejecutivo:    { maxUsers: 6,  maxInvoicesMonth: null },
  corporativo:  { maxUsers: 12, maxInvoicesMonth: null },
};

// ── Context ────────────────────────────────────────────────────────────────────
const PlanContext = createContext({ planId: 'corporativo', can: () => true, limits: PLAN_LIMITS.corporativo });

export function PlanProvider({ planId = 'corporativo', currentUser = null, children }) {
  // Se calcula UNA vez por render del proveedor, no dentro de can(): can() se
  // llama en cada pintado de cada gate, y leer el almacenamiento ahí sería
  // pagar ese costo cientos de veces por pantalla.
  const soporte = esCuentaSoporte(currentUser || usuarioDeLaSesion());

  const value = useMemo(() => ({
    planId,
    can: (feature) => {
      // El equipo de PJG ve todas las funciones, esté en el plan que esté la
      // empresa: entra a instalar, configurar y enseñar lo que el cliente
      // todavía no contrató. El cliente sigue viendo exactamente su plan.
      //
      // Va AQUÍ, en la única función por la que pasan todos los <PlanGate> y
      // todos los planCan() de la aplicación, y no en cada pantalla suelta: el
      // 13-09-2026 se parcheó solo «Usuarios y roles» y quedó el mismo
      // problema en las otras veinte funciones del mapa de arriba.
      if (soporte) return true;

      const allowed = FEATURE_PLAN_MAP[feature];
      if (!allowed) return true; // feature desconocida → permitir por defecto
      return allowed.includes(planId);
    },
    // `limits` NO se toca: son los topes que el backend hace cumplir de todos
    // modos (App\Support\LimitePlan). Que soporte pueda saltárselos se decide
    // allá, con su bitácora, no pintando otro número en la pantalla.
    limits: PLAN_LIMITS[planId] || PLAN_LIMITS.corporativo,
  }), [planId, soporte]);

  return <PlanContext.Provider value={value}>{children}</PlanContext.Provider>;
}

export function usePlan() {
  return useContext(PlanContext);
}

// ── Componente gate ────────────────────────────────────────────────────────────
export function PlanGate({ feature, children, fallback = null, showUpgrade = true }) {
  const { can, planId } = usePlan();

  if (can(feature)) return children;

  if (!showUpgrade) return fallback;

  const planNames = { emprendedor:'Emprendedor', ejecutivo:'Ejecutivo', corporativo:'Corporativo' };
  const required = (FEATURE_PLAN_MAP[feature] || [])[0];

  return (
    <div style={{
      background:'var(--surface)', border:'1.5px dashed var(--line)', borderRadius:12,
      padding:'24px 20px', textAlign:'center', color:'var(--muted)',
    }}>
      <div style={{ fontSize:28, marginBottom:8 }}>🔒</div>
      <p style={{ fontWeight:700, margin:'0 0 4px', color:'var(--fg)' }}>Función no disponible en tu plan</p>
      <p style={{ fontSize:13, margin:'0 0 12px' }}>
        Tu plan actual es <strong>{planNames[planId]}</strong>. Esta función está disponible desde el plan <strong>{planNames[required]}</strong>.
      </p>
      <a href="mailto:ventas@pjgsystem.pe?subject=Cambio de plan" style={{ display:'inline-block', padding:'8px 20px', borderRadius:8, background:'#0f2d55', color:'#fff', fontSize:13, fontWeight:700, textDecoration:'none' }}>
        Contactar para actualizar plan
      </a>
    </div>
  );
}

export { FEATURE_PLAN_MAP, PLAN_LIMITS };
