/* Registro de manuales "ricos" (con explicación paso a paso + maquetas HTML
 * calcadas de la pantalla real), indexados por el id del acceso del menú.
 * ManualesView renderiza el componente rico cuando existe para ese id; si no,
 * cae al layout de fichas de funcionalidades (manualsContent.js).
 *
 * Para añadir un manual rico: crea el componente en este directorio y súmalo
 * aquí con la clave = id del NAV_ITEM. */

import { ManualPOS } from './ManualPOS.jsx';
import { ManualConfiguracion } from './ManualConfiguracion.jsx';
import { ManualAplicaciones } from './ManualAplicaciones.jsx';
import { ManualDashboard } from './ManualDashboard.jsx';
import { ManualCaja } from './ManualCaja.jsx';
import { ManualProductos } from './ManualProductos.jsx';
import { ManualInventario } from './ManualInventario.jsx';
import { ManualCompras } from './ManualCompras.jsx';
import { ManualClientes } from './ManualClientes.jsx';
import { ManualSunat } from './ManualSunat.jsx';
import { ManualDigemid } from './ManualDigemid.jsx';
import { ManualReportes } from './ManualReportes.jsx';
import { ManualUsuarios } from './ManualUsuarios.jsx';
import { ManualProveedores, ManualOrdenesCompra, ManualRecepcion, ManualReabastecimiento } from './ManualCompraSubs.jsx';
import { ManualPromosFidelidad, ManualVentasAvanzadas, ManualMetasVentas, ManualOrdenesVenta, ManualEntregas, ManualFacturacionVentas } from './ManualVentasSubs.jsx';
import { ManualRetiros, ManualComplementos, ManualTamizaje, ManualTutoriales } from './ManualOtros.jsx';

export const RICH_MANUALS = {
  // Operación
  dashboard: ManualDashboard,
  pos: ManualPOS,
  cash: ManualCaja,
  inventory: ManualInventario,
  sales_loyalty: ManualPromosFidelidad,
  // Ventas avanzadas
  sales_advanced: ManualVentasAvanzadas,
  sales_goals: ManualMetasVentas,
  sales_orders: ManualOrdenesVenta,
  sales_delivery: ManualEntregas,
  sales_invoicing: ManualFacturacionVentas,
  // Compras avanzadas
  purchases: ManualCompras,
  purchase_providers: ManualProveedores,
  purchase_orders: ManualOrdenesCompra,
  purchase_receipts: ManualRecepcion,
  purchase_reorder: ManualReabastecimiento,
  // Catálogo / Gestión
  catalog: ManualProductos,
  customers: ManualClientes,
  // Cumplimiento
  billing: ManualSunat,
  digemid: ManualDigemid,
  digemid_retiros: ManualRetiros,
  // Análisis / Ayuda
  reports: ManualReportes,
  diagnostics: ManualTamizaje,
  tutorials: ManualTutoriales,
  // Sistema
  users_roles: ManualUsuarios,
  microhub: ManualAplicaciones,
  extensions: ManualComplementos,
  settings: ManualConfiguracion,
};
