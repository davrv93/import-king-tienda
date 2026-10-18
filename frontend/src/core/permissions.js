// El contrato de accesos (Fase 0): la MISMA fuente que lee el backend.
// De aquí salen los defaults de alcances y condiciones; el golden test
// (permisosContrato.golden.test.js) garantiza que vistas/acciones calcan.
// Solo `defaults` (4,6 kB), servido por el plugin `pjg-contrato-defaults` de
// vite.config.js desde ese mismo JSON: importarlo entero metía en la entrada
// el contrato completo (34 kB), que solo usa la pantalla de Accesos.
import { defaults as defaultsContrato } from 'virtual:contrato-accesos-defaults';

// Role definitions — what each role can access
export const ROLES = {
  admin:        { label: 'Administrador',   color: '#dc2626', badge: '#fef2f2', border: '#fecaca' },
  farmaceutico: { label: 'Encargado',       color: '#7c3aed', badge: '#f5f3ff', border: '#ddd6fe' },
  // Dr. (Médico): rol NUEVO para la futura historia clínica (recetará y enviará
  // a la botica bajo convenio). Hoy su dashboard es un placeholder «próximamente»
  // y NO ve nada de la operación/finanzas de la botica.
  dr:           { label: 'Dr. (Médico)',    color: '#0d9488', badge: '#ccfbf1', border: '#99f6e4' },
  supervisor:   { label: 'Supervisor',      color: '#0d9488', badge: '#ccfbf1', border: '#99f6e4' },
  vendedor:     { label: 'Vendedor',        color: '#0369a1', badge: '#f0f9ff', border: '#bae6fd' },
  compras:      { label: 'Compras',         color: '#d97706', badge: '#fffbeb', border: '#fde68a' },
  contador:     { label: 'Contador',        color: '#0f766e', badge: '#e9f3f1', border: '#99f6e4' },
  visualizador: { label: 'Visualizador',    color: '#6b7280', badge: '#f9fafb', border: '#e5e7eb' },
};

// Roles ACTIVOS por defecto: los únicos que se ofrecen al dar de alta usuarios y
// simular/previsualizar mientras el tenant no configure otra cosa. Los demás
// (supervisor, contador, compras, visualizador) SIGUEN existiendo en ROLES y
// ROLE_PERMISSIONS (reactivables sin tocar código), solo quedan inactivos. El
// admin nunca se desactiva. El backend guarda la lista efectiva por tenant en
// `roles.c{companyId}.activos` y la sirve en GET /role-permissions → roles_activos.
export const ROLES_ACTIVOS_DEFAULT = ['admin', 'vendedor', 'farmaceutico', 'dr'];

// Permissions per role — view IDs the role can access
//
// `avisos_whatsapp` queda SOLO en admin (que ya entra por el comodín '*'), y no
// se añade al farmacéutico a propósito: en el backend, /avisos/toggle, /canal,
// /probar y /bitacora están detrás de `role:admin`; lo único abierto es el GET
// del catálogo. Dárselo al farmacéutico le pintaría una pantalla donde cada
// interruptor y cada botón responde 403 — peor que no verla. Además, encender
// un aviso a clientes compromete a la empresa frente a terceros (consentimiento
// y baja), y esa es una decisión del titular del negocio, no del turno.
// Si una botica quiere delegarlo, el admin puede concederlo por empresa desde
// Usuarios y roles (customPermissions), sin tocar código — pero antes habría
// que aflojar también el `role:admin` de esas rutas.
// `creditos_hub` y `credito_cliente_detalle` acompañan a `market_credit` en
// cada rol: son la MISMA pantalla de cobranza, solo que el hub es el acceso que
// hoy figura en el menú. Quien podía ver el cuaderno de crédito antes no puede
// perderlo porque cambió el id del acceso — sin ellos, el vendedor que recibe
// el abono en mostrador no encuentra el módulo y el hash cae al dashboard.
// Las vistas `innomax_*` (vertical SERVICIO) se reparten a mano porque el
// vertical no comparte NINGÚN id con farmacia: un técnico con rol 'vendedor' en
// INNOMAX se quedaba con allowedViews vacío y el panel entero en blanco (safeView
// cae a activeVertical.home, que tampoco estaba permitido). En los demás rubros
// estos ids son inertes: no existe ítem de menú que los declare.
// `innomax_usuarios` NO se delega: es la pantalla de gestión del equipo, y
// `avisos_whatsapp` (Configuración = vinculación del bot) sigue admin-only por
// el mismo `role:admin` que ya protege sus rutas en el backend.
export const ROLE_PERMISSIONS = {
  admin:        ['*'],
  farmaceutico: ['dashboard','pos','cash','agent_services_farmacia','agent_services_celular','catalog','inventory','digemid','digemid_retiros','compliance','pharma_search','digemid_import','receipts_report','expiring_products','renipress_locales','diagnostics','customers','principios_activos','patologias','reclamaciones','tutorials','manuales','lavanderia', 'market_orders', 'market_credit', 'creditos_hub', 'credito_cliente_detalle', 'market_purchases', 'market_insights', 'market_guardian', 'market_ask','hc_recetas'],
  // Dr. (Médico): su día clínico — agenda, historia clínica (app del hub) y
  // pacientes. No toca operación ni finanzas de la botica.
  dr:           ['dashboard','agenda_servicios','hc_dia','hc_recetas','hc_reporte','hc_perfil','historia_clinica','customers','tutorials','manuales'],
  // Supervisor (jefe de turno): la operación del vendedor + visibilidad de
  // ventas del negocio, metas, cobranzas, reportes e inventario. NO ve costo/
  // margen/utilidad (esas quedan para admin y contador) pero SÍ puede anular.
  supervisor:   ['dashboard','pos','cash','agent_services_farmacia','agent_services_celular','catalog','customers','cotizaciones','diagnostics','tutorials','manuales','lavanderia','sales','sales_goals','reports','inventory', 'market_orders', 'market_credit', 'creditos_hub', 'credito_cliente_detalle', 'market_purchases', 'market_insights', 'market_guardian', 'market_ask', 'innomax_dashboard', 'innomax_incidencias', 'innomax_clientes', 'innomax_sedes', 'innomax_equipos', 'innomax_mantenimientos','hc_recetas', 'sales_forecast'],
  // Vendedor = cajero: solo SU operación de mostrador. Sin reporte de ventas
  // del negocio (`sales`/`sales_daily`) ni dashboard gerencial de `reports`;
  // el dashboard le muestra la variante operativa (sus propias ventas).
  vendedor:     ['dashboard','pos','cash','agent_services_farmacia','agent_services_celular','catalog','customers','reclamaciones','digemid_retiros','digemid','cotizaciones','diagnostics','tutorials','manuales','lavanderia', 'market_orders', 'market_credit', 'creditos_hub', 'credito_cliente_detalle', 'market_purchases', 'market_insights', 'market_guardian', 'market_ask', 'innomax_dashboard', 'innomax_incidencias', 'innomax_clientes', 'innomax_sedes', 'innomax_equipos', 'innomax_mantenimientos','hc_recetas'],
  compras:    ['dashboard','purchases','purchase_providers','purchase_orders','purchase_receipts','purchase_reorder','catalog','inventory','reports','purchases_report','expiring_products','tutorials','manuales', 'market_purchases'],
  // Contador: facturación electrónica, notas, guías, gastos, cuentas por pagar
  // y los reportes/analítica financieros. Junto con admin, es el ÚNICO que ve
  // costo/margen/utilidad (`costs:read`).
  contador:     ['dashboard','billing','sales_invoicing','sales_credit_notes','sales_debit_notes','guias_remision','expenses','payables','reports','profitability','estado_resultados','management_copilot','tutorials','manuales', 'sales_forecast'],
  visualizador: ['dashboard','reports','analytics_360','nl_analytics','pharma_search','cross_sell','customers_repurchase','perfiles_cartera','pricing_lab','demand_forecast','store_optimization','market_prices','digemid_import','sales','sales_daily','purchases_report','expiring_products','receipts_report','renipress_locales','diagnostics','tutorials','manuales', 'innomax_dashboard', 'innomax_incidencias', 'innomax_clientes', 'innomax_sedes', 'innomax_equipos', 'innomax_mantenimientos', 'innomax_reportes', 'sales_forecast'],
};

// Action-level permissions (optional granularity)
// `costs:read` gobierna la visibilidad de COSTO / MARGEN / UTILIDAD en las
// pantallas (tabla de Productos, detalle de venta, KPIs del dashboard). Solo
// admin (comodín '*') y contador la tienen; el resto ve precios de venta pero
// no el costo ni el margen.
// `sales:anular` habilita el botón «Anular» en POS/detalle de venta: reservado
// a admin y supervisor (el cajero ya no puede anular).
export const ROLE_ACTIONS = {
  admin:        ['*'],
  farmaceutico: ['customers:read','customers:write','pos:sell','catalog:write','hc:cobrar','catalog:lotes','sales:read','sales:reprint','sales:resend','catalog:price','catalog:baja','stock:adjust','agenda:citas','agenda:eliminar','wa:validar','wa:cobrar','wa:despachar','wa:rechazar','wa:repartidores','lav:recepcion','lav:estado','lav:entregar','lav:escanear','lav:avisar'],
  // Dr. (Médico): sus acciones son las de la app Historia Clínica.
  // El doctor agenda sus propias citas desde «Mi día» (agenda incrustada).
  dr:           ['agenda:citas','hc:leer','hc:consultar','hc:recetar','hc:anular_receta','hc:perfil','customers:read'],
  supervisor:   ['customers:read','customers:write','pos:sell','sales:anular','sales:descuento','cash:close_any','cash:view_any','reports:read','hc:cobrar','catalog:lotes','sales:read','sales:reprint','sales:resend','catalog:price','catalog:baja','stock:adjust','agenda:citas','agenda:eliminar','wa:validar','wa:cobrar','wa:despachar','wa:rechazar','wa:repartidores','lav:recepcion','lav:estado','lav:entregar','lav:escanear','lav:avisar','sales:export'],
  // sales:anular del vendedor llegó con «la cajera anula sus tickets del día»
  // (siempre acotado por alcance own + condición solo_dia del contrato).
  vendedor:     ['customers:read','customers:write','pos:sell','catalog:read','catalog:write','reclamaciones:read','reclamaciones:write','sales:anular','hc:cobrar','catalog:lotes','sales:read','sales:reprint','sales:resend','catalog:price','catalog:baja','stock:adjust','agenda:citas','agenda:eliminar','wa:validar','wa:cobrar','wa:despachar','wa:rechazar','wa:repartidores','lav:recepcion','lav:estado','lav:entregar','lav:escanear','lav:avisar'],
  compras:      ['catalog:read','purchases:write','catalog:price','catalog:baja','stock:adjust'],
  contador:     ['reports:read','cash:view_any','costs:read','sunat:read','sunat:write','expenses:read','expenses:write','costs:write','sales:read','sales:resend','sales:export'],
  visualizador: ['reports:read','catalog:read','sales:read','sales:export'],
};

// customPermissions (opcional): mapa { role: [viewIds...] } cargado desde
// GET /role-permissions — permite que el admin de cada compañía reconfigure
// el acceso por rol sin tocar código. Si no se provee (o el rol no tiene
// override guardado), se usa ROLE_PERMISSIONS como respaldo.
// Los permisos por-empresa (GET /role-permissions) se comparten en un
// singleton de módulo: App.jsx los baja UNA vez y todos los usePermission
// —incluido el Sidebar, que no recibía el parámetro y caía al respaldo
// hardcodeado— los ven. Sin esto, un permiso concedido desde Usuarios y
// roles se guardaba bien pero el menú seguía escondiendo la vista.
let CUSTOM_PERMISSIONS = null;
export function setCustomPermissions(mapa) { CUSTOM_PERMISSIONS = mapa || null; }

export function usePermission(currentUser, customPermissions = null) {
  const role = currentUser?.role || 'vendedor';
  const efectivos = customPermissions || CUSTOM_PERMISSIONS;
  const viewPerms   = (efectivos && efectivos[role]) || ROLE_PERMISSIONS[role] || ROLE_PERMISSIONS.vendedor;

  // ── Fase 1 (Accesos por Rol): acciones y alcances con override por empresa ──
  // GET /role-permissions trae `accesos[rol] = {acciones, alcances, condiciones}`
  // (defaults del contrato + lo que el admin haya guardado). Sin payload —o en
  // roles sin override— se cae a los defaults hardcodeados de siempre: el
  // comportamiento no cambia hasta que alguien edite algo (fail-safe).
  const accesosRol  = efectivos?.accesos?.[role] || null;
  const actionPerms = accesosRol?.acciones ?? (ROLE_ACTIONS[role] || []);
  const alcances    = accesosRol?.alcances ?? (defaultsContrato.alcances[role] || {});
  const condiciones = accesosRol?.condiciones ?? (defaultsContrato.condiciones[role] || {});

  return {
    role,
    roleLabel: ROLES[role]?.label || role,
    canAccess:  (viewId)  => viewPerms.includes('*')   || viewPerms.includes(viewId),
    can:        (action)  => actionPerms.includes('*') || actionPerms.includes(action),
    // Alcance de datos del módulo: 'own' (solo lo mío) | 'all' | 'camara'.
    // El backend es el juez real; esto pinta la UI (badge, filtros).
    scopeOf:    (modulo)  => (role === 'admin' ? 'all' : (alcances[modulo] || 'all')),
    // Condición de una acción concedida ('solo_dia', 'tope_por_cliente'…) o null.
    condicionDe: (action) => condiciones[action] || null,
    isAdmin:    role === 'admin',
    isFarmaceutico: role === 'admin' || role === 'farmaceutico',
  };
}

export function PermissionGate({ currentUser, require, requireAction, fallback = null, children }) {
  const { canAccess, can } = usePermission(currentUser);
  if (require       && !canAccess(require))     return fallback;
  if (requireAction && !can(requireAction))     return fallback;
  return children;
}
