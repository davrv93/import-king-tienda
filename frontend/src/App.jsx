import { envVal, publicBase } from './core/runtimeEnv.js';
import * as Shared from "./core/armazon.jsx";
import React, { lazy, Suspense } from "react";
import { useEsMovil } from './core/movil.js';
import { PlanProvider } from "./core/PlanGate.jsx";
import { lazyOverlay, precalentar } from './core/lazyOverlay.jsx';
// La hoja del tablero se queda en la hoja de entrada, en el mismo sitio de la
// cascada que antes (DashboardView ahora es perezoso; partir el CSS es la 3.2).
import './styles/inicio.css';
import { usePermission, setCustomPermissions } from './core/permissions.js';
import { isMarketMode, MARKET_HIDDEN_VIEWS } from './core/businessMode.js';
import { getActiveVertical, allVerticalRouteIds } from './verticals/index.js';
import { microAppExtras } from './config/navigation.js';
import { startOfflineSaleSync, saveSnapshot, loadSnapshot, listQueuedSales, getQueueCounts, OFFLINE_SALE_SYNCED_EVENT } from './core/offlineSales.js';
import { programarPrecargaDeVistas } from './core/prefetchViews.js';
import { huellaEmpresas, precargarLogoTicket } from './core/logoEmpresa.js';
import { olvidarEtags } from './core/apiEtags.js';
import { startOfflineDataPrefetch } from './core/prefetchOfflineData.js';
import { fijarVistaDeAterrizaje, marcarVistaLista, esperarVistaLista, trasVistaLista } from './core/vistaLista.js';
import { startNetworkHeartbeat } from './core/netStatus.js';
import { ViewErrorBoundary } from './components/ViewErrorBoundary.jsx';
import { GlobalOfflineBanner } from './components/GlobalOfflineBanner.jsx';
import { OfflinePrefetchPill } from './components/OfflinePrefetchPill.jsx';
import { MICRO_MODE } from './core/microMode.js';
import { microMatchPath } from './core/microRouter.js';
import { aplicarMarcaTab } from './core/tabBrand.js';
import { destinoLoginQwik, irALoginQwik } from './core/loginQwik.js';
import { navigateTo, readRouteString, splitRoute, routeStringFor as routeStringForVertical } from './core/router.js';
const {
  useCallback,
  useEffect,
  useRef,
  useState,
  usePersistentState,
  useHashRoute,
  microAppsFetchedOnce,
  getStoredAuth,
  setStoredAuth,
  clearSunatAccessToken,
  SALES_RUNTIME_SEED,
  PURCHASES_INITIAL,
  DIGEMID_ALERTS_INITIAL,
  NAV_IDS,
  FULL_ONBOARDING_KEY,
  COMPANIES_KEY,
  ACTIVE_COMPANY_KEY,
  saveCompanies,
  saveActiveCompanyId,
  getImpersonation,
  getPreviewRole,
  verificarSesionActiva,
  NAV_ITEMS,
  REPORTS_SUBMENU,
  COMPANY_TEMPLATE,
  COMPANY_DEMO,
  getActiveCompany,
  asArray,
  useToast,
  apiFetch,
  useActiveMicroApps,
  setActiveCompanySlugForApi,
  getActiveBranchId,
  setActiveBranchId,
  normalizeProductRows,
  normalizeSalePayload,
  SALES_VIEW_TABS,
  PURCHASE_VIEW_TABS,
  PERSONAL_VIEW_TABS,
  AppShell,
  ToastContainer,
  Button,
} = Shared;

const lazyNamed = (loader, exportName) =>
  lazy(() => loader().then((module) => ({ default: module[exportName] })));

// ── Fuera de la entrada (plan de rendimiento 3.1) ───────────────────────────
// El tablero es la vista de aterrizaje: su import() sale YA, en paralelo con el
// arranque, para que no quede en cascada detrás de la sesión y los datos.
const cargarDashboard = () => import('./views/DashboardView.jsx');
cargarDashboard().catch(() => {});
const DashboardView = lazy(cargarDashboard);
// Formatos de cumplimiento: vista de ruta (va bajo el Suspense del contenido);
// se precalienta tras el primer pintado porque prefetchViews solo mira views/.
const cargarCompliance = () => import('./complianceFormats.jsx');
const ComplianceFormatsView = lazyNamed(cargarCompliance, 'ComplianceFormatsView');
precalentar(cargarCompliance);
// Overlays: se bajan al abrirse (y se precalientan tras el primer pintado).
// El lanzador del chatbot aparece cuando el navegador queda ocioso tras pintar.
const CommandCenter = lazyOverlay(() => import('./components/CommandCenter.jsx'), 'CommandCenter');
const GeminiRAGChat = lazyOverlay(() => import('./components/GeminiRAGChat.jsx'), 'GeminiRAGChat');
const EdgeAiChatbot = lazyOverlay(() => import('./edgeAiChatbot.jsx'), 'EdgeAiChatbot', { cuando: 'idle' });
// Solo modo market (ya va detrás de `marketMode &&`): no se precalienta.
const KipuSuggestions = lazyOverlay(() => import('./components/KipuSuggestions.jsx'), 'KipuSuggestions', { cuando: 'siempre', precalentar: false });

const ROUTE_IDS = [...new Set([
  ...allVerticalRouteIds(),
  ...NAV_IDS,
  ...REPORTS_SUBMENU.map(item => item.id),
  ...Object.keys(PURCHASE_VIEW_TABS || {}),
  ...Object.keys(PERSONAL_VIEW_TABS || {}),
  ...Object.keys(SALES_VIEW_TABS || {}),
])];

const POSView = lazyNamed(() => import("./views/POSView.jsx"), "POSView");
// Modo MICRO: POS simplificado (diseño aprobado Pos.dc.html). Solo se monta
// con VITE_MICRO_MODE=1; el modo normal sigue usando POSView intacto.
const MicroPosView = lazyNamed(
  () => import("./views/MicroPosView.jsx"),
  "MicroPosView",
);
// Modo MICRO: dashboard minimalista «Inicio» (diseño Dashboard.dc.html). Solo
// se monta con VITE_MICRO_MODE=1; el modo normal sigue usando DashboardView.
const MicroDashboardView = lazyNamed(
  () => import("./views/MicroDashboardView.jsx"),
  "MicroDashboardView",
);
// Recargas celular/Yape (módulo micro; navega solo en el build MICRO).
const RecargasView = lazyNamed(
  () => import("./views/RecargasView.jsx"),
  "RecargasView",
);
// Combos de botica (micro): kits a precio global y 2x1/3x2 sobre el motor de promos.
const MicroCombosView = lazyNamed(
  () => import("./views/MicroCombosView.jsx"),
  "MicroCombosView",
);
// Fiado (micro): cobro de deudas del cuaderno del barrio sobre cuentas por cobrar.
const MicroFiadoView = lazyNamed(
  () => import("./views/MicroFiadoView.jsx"),
  "MicroFiadoView",
);
// Seguridad y cumplimiento (micro).
const MicroPanicoView = lazyNamed(
  () => import("./views/MicroPanicoView.jsx"),
  "MicroPanicoView",
);
const MicroReclamacionesView = lazyNamed(
  () => import("./views/MicroReclamacionesView.jsx"),
  "MicroReclamacionesView",
);
// Avisos por WhatsApp: configuración del canal, catálogo de avisos y bitácora.
// La «puerta» pinta la v2 si la app «avisos-whatsapp-v2» está activa en el
// Hub y la v1 (AvisosWhatsAppView) si no — pausarla vuelve a la clásica.
const AvisosWhatsAppView = lazyNamed(
  () => import("./views/AvisosWhatsAppV2View.jsx"),
  "AvisosWhatsAppPuerta",
);
// Pedidos WhatsApp: venta por chat con pago Yape y validación en caja.
const PedidosWhatsAppView = lazy(() => import("./views/PedidosWhatsAppView.jsx"));
// Campañas de marca sobre las órdenes (app «campanas» del Hub).
const CampanasView = lazy(() => import("./views/CampanasView.jsx"));
// Inventario por lotes de ingreso con PEPS (docs/PLAN_TRABAJO_LOTES_PEPS.md).
const LotesView = lazy(() => import("./views/LotesView.jsx"));
// Pedidos por cliente: órdenes del mismo cliente unidas y reparto del stock.
const PedidosClienteView = lazy(() => import("./views/PedidosClienteView.jsx"));
const WhatsAppVentasView = lazy(() => import("./views/WhatsAppVentasView.jsx"));
const RepartidoresView = lazy(() => import("./views/RepartidoresView.jsx"));
const AgendaServiciosView = lazy(() => import("./views/AgendaServiciosView.jsx"));
const VitrinaWebView = lazy(() => import("./views/VitrinaWebView.jsx"));
const EncarteDigitalView = lazy(() => import("./views/EncarteDigitalView.jsx"));
// Proveedores (micro): comparador de precios con bonificación y precio real.
const MicroProveedoresView = lazyNamed(
  () => import("./views/MicroProveedoresView.jsx"),
  "MicroProveedoresView",
);
// Alertas antifraude (micro): bandeja + configuración, solo admin.
const MicroAlertasView = lazyNamed(
  () => import("./views/MicroAlertasView.jsx"),
  "MicroAlertasView",
);
// Finanzas (micro): calendario de pagos, punto de equilibrio y gastos con foto.
const MicroFinanzasView = lazyNamed(
  () => import("./views/MicroFinanzasView.jsx"),
  "MicroFinanzasView",
);
// Orden de compra (micro): comparar la lista completa y repartirla entre proveedores.
const MicroOrdenCompraView = lazyNamed(
  () => import("./views/MicroOrdenCompraView.jsx"),
  "MicroOrdenCompraView",
);
// Libro de reclamaciones PÚBLICO: lo abre el cliente en su propio celular desde
// el QR del mostrador, así que se monta ANTES del login — si quedara detrás,
// nadie podría reclamar, que es justo lo que la norma exige garantizar.
const PublicReclamacionesView = lazyNamed(
  () => import("./views/MicroReclamacionesView.jsx"),
  "PublicReclamacionesView",
);
// Ofertas (micro): contenedor de los DOS tipos — la vista de combos de arriba
// en una pestaña y el programa de puntos (regla + clientes) en la otra.
const MicroOfertasView = lazyNamed(
  () => import("./views/MicroOfertasView.jsx"),
  "MicroOfertasView",
);
const CashView = lazyNamed(() => import("./views/CashView.jsx"), "CashView");
const InventoryView = lazyNamed(
  () => import("./views/InventoryView.jsx"),
  "InventoryView",
);
const ProductCatalogView = lazyNamed(
  () => import("./views/ProductCatalogView.jsx"),
  "ProductCatalogView",
);
const PurchasesView = lazyNamed(
  () => import("./views/PurchasesView.jsx"),
  "PurchasesView",
);
const PersonalView = lazyNamed(
  () => import("./views/personal/PersonalView.jsx"),
  "PersonalView",
);
const SalesAdvancedView = lazyNamed(
  () => import("./views/sales/SalesAdvancedView.jsx"),
  "SalesAdvancedView",
);
const SalesQuotesView = lazyNamed(
  () => import("./views/sales/SalesQuotesView.jsx"),
  "SalesQuotesView",
);
const SalesOnlineView = lazyNamed(
  () => import("./views/sales/SalesOnlineView.jsx"),
  "SalesOnlineView",
);
const SalesPricelistsView = lazyNamed(
  () => import("./views/sales/SalesPricelistsView.jsx"),
  "SalesPricelistsView",
);
const SalesLoyaltyView = lazyNamed(
  () => import("./views/sales/SalesLoyaltyView.jsx"),
  "SalesLoyaltyView",
);
const SalesSubscriptionsView = lazyNamed(
  () => import("./views/sales/SalesSubscriptionsView.jsx"),
  "SalesSubscriptionsView",
);
const SalesOrdersView = lazyNamed(
  () => import("./views/sales/SalesOrdersView.jsx"),
  "SalesOrdersView",
);
const SalesDeliveryView = lazyNamed(
  () => import("./views/sales/SalesDeliveryView.jsx"),
  "SalesDeliveryView",
);
const SalesInvoicingView = lazyNamed(
  () => import("./views/sales/SalesInvoicingView.jsx"),
  "SalesInvoicingView",
);
const SalesCreditNotesView = lazyNamed(
  () => import("./views/sales/SalesCreditNotesView.jsx"),
  "SalesCreditNotesView",
);
const SalesDebitNotesView = lazyNamed(
  () => import("./views/sales/SalesDebitNotesView.jsx"),
  "SalesDebitNotesView",
);
const SalesChatterView = lazyNamed(
  () => import("./views/sales/SalesChatterView.jsx"),
  "SalesChatterView",
);
const SalesAnalyticsView = lazyNamed(
  () => import("./views/sales/SalesAnalyticsView.jsx"),
  "SalesAnalyticsView",
);
const SalesGoalsView = lazyNamed(
  () => import("./views/sales/SalesGoalsView.jsx"),
  "SalesGoalsView",
);
const DigemidAlertsView = lazyNamed(
  () => import("./views/OperationalViews.jsx"),
  "DigemidAlertsView",
);
const RetirosView = lazyNamed(
  () => import("./views/OperationalViews.jsx"),
  "RetirosView",
);
const BillingView = lazyNamed(
  () => import("./views/BillingView.jsx"),
  "BillingView",
);
const ExpiringProductsView = lazyNamed(
  () => import("./views/ExpiringProductsView.jsx"),
  "ExpiringProductsView",
);
const ReportsHomeView = lazyNamed(
  () => import("./views/ReportsHomeView.jsx"),
  "ReportsHomeView",
);
const SalesReportView = lazyNamed(
  () => import("./views/SalesReportView.jsx"),
  "SalesReportView",
);
const SalesForecastView = lazyNamed(() => import('./views/SalesForecastView.jsx'), 'SalesForecastView');
const VentasPorMarcaView = lazyNamed(() => import("./views/VentasPorMarcaView.jsx"), "VentasPorMarcaView");
const SalesItemsReportView = lazyNamed(
  () => import("./views/SalesItemsReportView.jsx"),
  "SalesItemsReportView",
);
const PurchasesReportView = lazyNamed(
  () => import("./views/PurchasesReportView.jsx"),
  "PurchasesReportView",
);
const DeliveryView = lazyNamed(
  () => import("./views/OperationalViews.jsx"),
  "DeliveryView",
);
const GuiaRemisionView = lazyNamed(
  () => import("./views/GuiaRemisionView.jsx"),
  "GuiaRemisionView",
);
const ReceiptsReportView = lazyNamed(
  () => import("./views/ReceiptsReportView.jsx"),
  "ReceiptsReportView",
);
const SalesDailyReportView = lazy(
  () => import("./views/SalesDailyReportView.jsx"),
);
const SemanticDiagnosticsView = lazyNamed(
  () => import("./views/SemanticDiagnosticsView.jsx"),
  "SemanticDiagnosticsView",
);
const ProductionView = lazyNamed(
  () => import("./views/SettingsView.jsx"),
  "ProductionView",
);
const SettingsView = lazyNamed(
  () => import("./views/SettingsView.jsx"),
  "SettingsView",
);
const CustomersView = lazyNamed(() => import('./views/CustomersView.jsx'), 'CustomersView');
const MarketOrdersView = lazyNamed(() => import('./views/MarketOrdersView.jsx'), 'MarketOrdersView');
const MarketCreditView = lazyNamed(() => import('./views/MarketCreditView.jsx'), 'MarketCreditView');
const AgentServicesFarmaciaView = lazyNamed(() => import('./views/AgentServicesFarmaciaView.jsx'), 'AgentServicesFarmaciaView');
const MarketPurchasesView = lazyNamed(() => import('./views/MarketPurchasesView.jsx'), 'MarketPurchasesView');
const ExpensesView = lazyNamed(() => import('./views/ExpensesView.jsx'), 'ExpensesView');
const CreditosHubView = lazyNamed(() => import('./views/CreditosHubView.jsx'), 'CreditosHubView');
const CotizacionesView = lazyNamed(() => import('./views/CotizacionesView.jsx'), 'CotizacionesView');
const CreditoClienteDetalleView = lazyNamed(
  () => import("./views/CreditoClienteDetalleView.jsx"),
  "CreditoClienteDetalleView",
);
const MarketInsightsView = lazyNamed(() => import('./views/MarketInsightsView.jsx'), 'MarketInsightsView');
const MarketGuardianView = lazyNamed(() => import('./views/MarketGuardianView.jsx'), 'MarketGuardianView');
const MarketAskView = lazyNamed(() => import('./views/MarketAskView.jsx'), 'MarketAskView');
const UsersRolesView = lazyNamed(() => import('./views/UsersRolesView.jsx'), 'UsersRolesView');
const AccesosRolesView = React.lazy(() => import('./views/AccesosRolesView.jsx'));
const LavanderiaView = React.lazy(() => import('./views/LavanderiaView.jsx'));
const HistoriaClinicaView = React.lazy(() => import('./views/HistoriaClinicaView.jsx'));
const EquipoAccesosView = React.lazy(() => import('./views/EquipoAccesosView.jsx'));
const TestResultsView = lazyNamed(() => import('./views/TestResultsView.jsx'), 'TestResultsView');
// Selector de sucursal (multi-sucursal, FASE 2): píldora topbar + gate post-login.
import { BranchSwitcher, useBranchGate } from './components/BranchGate.jsx';
// El modal de sucursal solo sale tras el login con >1 sucursal: perezoso.
const BranchGateModal = lazyOverlay(() => import('./components/BranchGateModal.jsx'), 'BranchGateModal', { cuando: 'siempre' });
const MicroHubView = lazyNamed(() => import('./views/MicroHubView.jsx'), 'MicroHubView');
const SucursalesView = lazyNamed(() => import('./views/SucursalesView.jsx'), 'SucursalesView');
const TemasView = lazyNamed(() => import('./views/TemasView.jsx'), 'TemasView');
const PosDesignerView = lazyNamed(() => import('./views/PosDesignerView.jsx'), 'PosDesignerView');
const Analytics360View = lazyNamed(() => import('./views/Analytics360View.jsx'), 'Analytics360View');
const NlAnalyticsView = lazyNamed(() => import('./views/NlAnalyticsView.jsx'), 'NlAnalyticsView');
const ManagementCopilotView = lazyNamed(() => import('./views/ManagementCopilotView.jsx'), 'ManagementCopilotView');
const DecisionMemoryView = lazyNamed(() => import('./views/DecisionMemoryView.jsx'), 'DecisionMemoryView');
const PharmaSearchView = lazyNamed(() => import('./views/PharmaSearchView.jsx'), 'PharmaSearchView');
const EquivalenciasView = lazyNamed(() => import('./views/EquivalenciasView.jsx'), 'EquivalenciasView');
const FrigoDashboardView = lazyNamed(() => import('./views/FrigoDashboardView.jsx'), 'FrigoDashboardView');
// INNOMAX (vertical «servicio»): mantenimiento de sistemas de seguridad.
// En diferido como el resto: nueve pantallas de una sola empresa no pueden
// pesar en el arranque de todas las demás.
const InnomaxDashboardView      = lazyNamed(() => import('./views/InnomaxDashboardView.jsx'), 'InnomaxDashboardView');
const InnomaxIncidenciasView    = lazyNamed(() => import('./views/InnomaxIncidenciasView.jsx'), 'InnomaxIncidenciasView');
const InnomaxClientesView       = lazyNamed(() => import('./views/InnomaxClientesV2.jsx'), 'InnomaxClientesListaView');
const InnomaxClienteDetalleView = lazyNamed(() => import('./views/InnomaxClientesV2.jsx'), 'InnomaxClienteDetalleView');
const InnomaxSedeDetalleView    = lazyNamed(() => import('./views/InnomaxClientesV2.jsx'), 'InnomaxSedeDetalleView');
const InnomaxSedesView          = lazyNamed(() => import('./views/InnomaxCatalogosView.jsx'), 'InnomaxSedesView');
const InnomaxEquiposView        = lazyNamed(() => import('./views/InnomaxCatalogosView.jsx'), 'InnomaxEquiposView');
const InnomaxMantenimientosView = lazyNamed(() => import('./views/InnomaxOperacionView.jsx'), 'InnomaxMantenimientosView');
const InnomaxUsuariosView       = lazyNamed(() => import('./views/InnomaxOperacionView.jsx'), 'InnomaxUsuariosView');
const InnomaxReportesView       = lazyNamed(() => import('./views/InnomaxOperacionView.jsx'), 'InnomaxReportesView');
const InnomaxGerenciaView       = lazyNamed(() => import('./views/InnomaxOperacionView.jsx'), 'InnomaxGerenciaView');
const InnomaxInformesView       = lazyNamed(() => import('./views/InnomaxOperacionView.jsx'), 'InnomaxInformesView');
const InnomaxDemoView           = lazyNamed(() => import('./views/InnomaxDemoView.jsx'), 'default');
const InnomaxTecnicosView       = lazyNamed(() => import('./views/innomaxPase.jsx'), 'InnomaxTecnicosView');
const InnomaxPaseView           = lazyNamed(() => import('./views/InnomaxPaseView.jsx'), 'InnomaxPaseView');
const FrigoReceptionView = lazyNamed(() => import('./views/FrigoReceptionView.jsx'), 'FrigoReceptionView');
const FrigoSalesReportView = lazyNamed(() => import('./views/FrigoSalesReportView.jsx'), 'FrigoSalesReportView');
const FrigoValorizacionView = lazyNamed(() => import('./views/FrigoValorizacionView.jsx'), 'FrigoValorizacionView');
const FrigoCreditosView = lazyNamed(() => import('./views/FrigoCreditosView.jsx'), 'FrigoCreditosView');
const FrigoProductoVendidoView = lazyNamed(() => import('./views/FrigoProductoVendidoView.jsx'), 'FrigoProductoVendidoView');
const MorningReportView = lazyNamed(() => import('./views/MorningReportView.jsx'), 'MorningReportView');
const InicioMovil = lazyNamed(() => import('./components/movil/InicioMovil.jsx'), 'InicioMovil');
const ExpiringPromosView = lazyNamed(() => import('./views/ExpiringPromosView.jsx'), 'ExpiringPromosView');
const CrossSellView = lazyNamed(() => import('./views/CrossSellView.jsx'), 'CrossSellView');
const DemandForecastView = lazyNamed(() => import('./views/DemandForecastView.jsx'), 'DemandForecastView');
const PerfilesCompraView = lazyNamed(() => import('./views/PerfilesCompraView.jsx'), 'PerfilesCompraView');
const PerfilesCarteraView = lazyNamed(() => import('./views/PerfilesCarteraView.jsx'), 'PerfilesCarteraView');
const PricingLabView = lazyNamed(() => import('./views/PricingLabView.jsx'), 'PricingLabView');
const MarketPricesView = lazyNamed(() => import('./views/MarketPricesView.jsx'), 'MarketPricesView');
const StaffPlannerView = lazyNamed(() => import('./views/StaffPlannerView.jsx'), 'StaffPlannerView');
const StoreOptimizationView = lazyNamed(() => import('./views/StoreOptimizationView.jsx'), 'StoreOptimizationView');
const BiCommercialView = lazyNamed(() => import('./views/BiCommercialView.jsx'), 'BiCommercialView');
const ProfitabilityView = lazyNamed(() => import('./views/ProfitabilityView.jsx'), 'ProfitabilityView');
const EstadoResultadosView = lazyNamed(() => import('./views/EstadoResultadosView.jsx'), 'EstadoResultadosView');
const ServiciosView = lazyNamed(() => import('./views/ServiciosView.jsx'), 'ServiciosView');
const PrincipiosActivosView = lazyNamed(() => import('./views/PrincipiosActivosView.jsx'), 'PrincipiosActivosView');
const PatologiasView = lazyNamed(() => import('./views/PatologiasView.jsx'), 'PatologiasView');
const RoleSimulatorView = lazyNamed(() => import('./views/RoleSimulatorView.jsx'), 'RoleSimulatorView');
const InventoryGuardianView = lazyNamed(() => import('./views/InventoryGuardianView.jsx'), 'InventoryGuardianView');
const ExpiryGuardianView = lazyNamed(() => import('./views/ExpiryGuardianView.jsx'), 'ExpiryGuardianView');
const RiskAuditView = lazyNamed(() => import('./views/RiskAuditView.jsx'), 'RiskAuditView');
const GeoMarketView = lazyNamed(() => import('./views/GeoMarketView.jsx'), 'GeoMarketView');
const GeoMarketGoogleView = lazyNamed(() => import('./views/GeoMarketGoogleView.jsx'), 'GeoMarketGoogleView');
const OfficialDataView = lazyNamed(() => import('./views/OfficialDataView.jsx'), 'OfficialDataView');
const Zona360View = lazyNamed(() => import('./views/Zona360View.jsx'), 'Zona360View');
const Impulso360View = lazyNamed(() => import('./views/Impulso360View.jsx'), 'Impulso360View');
const RenipressLocalesView = lazyNamed(() => import('./views/RenipressLocalesView.jsx'), 'RenipressLocalesView');
const ExtensionsView = lazyNamed(() => import('./views/ExtensionsView.jsx'), 'ExtensionsView');
const LoginView = lazyNamed(() => import("./views/LoginView.jsx"), "LoginView");
const TutorialsView = lazyNamed(
  () => import("./views/TutorialsView.jsx"),
  "TutorialsView",
);
const ManualesView = lazyNamed(
  () => import("./views/ManualesView.jsx"),
  "ManualesView",
);
const PublicCpeSearchView = lazyNamed(
  () => import("./views/PublicCpeSearchView.jsx"),
  "PublicCpeSearchView",
);
// Guía inicial y tour de misión: viven en el chunk de Tutoriales y antes se
// montaban siempre (cerrados), así que el arranque bajaba TutorialsView
// (58 kB) en cada carga. Ahora se bajan al abrirse; tras la vista de
// aterrizaje se precalientan para que abran también sin red.
const FullSystemOnboarding = lazyOverlay(() => import("./views/TutorialsView.jsx"), "FullSystemOnboarding");
const GuidedMissionTour = lazyOverlay(() => import("./views/TutorialsView.jsx"), "GuidedMissionTour");

// Pantallas de excepción y elección de guía: fuera de la entrada, se bajan
// cuando se pintan (components/PantallasDeExcepcion.jsx, GuiaPrimerIngreso.jsx).
const cargarExcepciones = () => import("./components/PantallasDeExcepcion.jsx");
const SessionExpiredScreen = lazyOverlay(cargarExcepciones, "SessionExpiredScreen", { cuando: "siempre" });
const NoCompanyLanding = lazyOverlay(cargarExcepciones, "NoCompanyLanding", { cuando: "siempre" });
const ImpersonationBanner = lazyOverlay(cargarExcepciones, "ImpersonationBanner", { cuando: "siempre" });
const PreviewRoleBanner = lazyOverlay(cargarExcepciones, "PreviewRoleBanner", { cuando: "siempre" });
const SoporteCerradoModal = lazyOverlay(cargarExcepciones, "SoporteCerradoModal", { cuando: "siempre" });
const cargarGuiaPrimerIngreso = () => import("./components/GuiaPrimerIngreso.jsx");
const FirstLoginGuideChoice = lazyOverlay(cargarGuiaPrimerIngreso, "FirstLoginGuideChoice");

// «No autorizado» y las migas del modo MICRO: fuera de la entrada. La primera
// se precalienta (puede tocar sin red); las migas solo existen en MICRO.
const NoAutorizadoView = lazyOverlay(() => import("./components/NoAutorizadoView.jsx"), null, { cuando: "siempre" });
const MicroBreadcrumbs = lazyOverlay(() => import("./components/MicroBreadcrumbs.jsx"), "MicroBreadcrumbs", { cuando: "siempre", precalentar: MICRO_MODE });

const ONBOARDING_CHOICE_KEY = "eule_farma_onboarding_choice_v1";
const SA_CREATE_COMPANY_FLAG = "pjg_sa_create_company";

// Recoge el token de handoff (#sso=...) que deja el login "genérico" del
// dominio principal al redirigir a un usuario a su propio subdominio —
// evita que tenga que volver a escribir su contraseña ahí.
//
// ── POR QUÉ ESTO PIDE CONFIRMACIÓN DESDE EL 13-09-2026 (auditoría · A-05) ────
//
// El fragmento lleva la sesión ENTERA en claro, y hasta hoy se aceptaba sin
// preguntar nada. Eso convertía cualquier enlace en un cambio de identidad:
// bastaba mandarle a la cajera `https://sudominio/#sso=<sesión del atacante>`
// para que su turno entero —ventas, clientes, caja— se registrara en la cuenta
// de otro. No hace falta robar nada; se REGALA una sesión y se espera.
//
// El arreglo de libro es un código de un solo uso canjeado en el servidor. Aquí
// no cabe todavía: el salto va del apex a un subdominio que atiende OTRA
// instancia con OTRA base, así que no hay ningún sitio donde los dos extremos
// puedan mirar el mismo código. Ese rediseño está en la lista de inversión.
//
// Lo que sí se puede hoy, y cierra el ataque de raíz: enseñar de quién es la
// sesión y no entrar sin un sí. Un enlace hostil deja de ser silencioso —la
// persona ve un nombre que no es el suyo— y el fragmento se borra del historial
// en cuanto se lee, pase lo que pase.
function leerHandoffPendiente() {
  const hash = window.location.hash || '';
  const marca = '#sso=';
  if (!hash.startsWith(marca)) return null;
  // Fuera del historial SIEMPRE, aunque luego se rechace: el token no puede
  // quedarse en la barra de direcciones ni en el historial del navegador.
  window.history.replaceState(null, '', window.location.pathname + window.location.search);
  try {
    const auth = JSON.parse(decodeURIComponent(hash.slice(marca.length)));
    return auth?.access_token ? auth : null;
  } catch {
    return null;
  }
}

function App() {
  const [auth, setAuth] = useState(() => getStoredAuth());
  // Sesión que llegó por enlace y aún no se ha aceptado (ver leerHandoffPendiente).
  const [handoff, setHandoff] = useState(() => leerHandoffPendiente());

  // Botón de pánico: arma el atajo silencioso mientras hay sesión. NO renderiza
  // nada ni deja rastro en pantalla — cualquier señal visible delataría al
  // cajero durante un asalto.
  //
  // Va AQUÍ, con el resto de hooks, y no más abajo: este componente hace
  // varios `return` tempranos (login, landing, libro público) y un hook
  // después de ellos se ejecuta en unos renders y en otros no. Eso es el
  // error #310 de React —«se renderizaron más hooks que en el render
  // anterior»— que rompía la app al iniciar sesión.
  // Botón de pánico (solo MICRO): el módulo se baja únicamente en esa edición.
  const panicoArmado = MICRO_MODE && !!auth?.access_token;
  useEffect(() => {
    if (!panicoArmado) return undefined;
    let vivo = true;
    let desarmar = null;
    import("./core/panicArm.js")
      .then((m) => { if (vivo) desarmar = m.armarPanico(); })
      .catch(() => { /* sin armado: el pánico nunca avisa en pantalla */ });
    return () => { vivo = false; if (typeof desarmar === "function") desarmar(); };
  }, [panicoArmado]);
  const [sessionExpired, setSessionExpired] = useState(false);
  const [offlinePrefetch, setOfflinePrefetch] = useState(null);
  // O6: el POS se está pintando con la copia guardada mientras llega la red.
  const [posDeCopia, setPosDeCopia] = useState(false);
  // Permisos efectivos para efectos declarados antes de calcularlos (O4).
  const permisosRef = useRef(null);
  // ¿Se aterrizó en el POS? (lo fija el efecto de la vista de aterrizaje).
  const aterrizaEnPos = useRef(false);
  const [products, setProducts] = useState([]);
  const [cashSession, setCashSession] = useState({ status: "closed" });
  const [sales, setSales] = useState(SALES_RUNTIME_SEED);
  const [purchases, setPurchases] = useState(PURCHASES_INITIAL);
  const [digemidAlerts, setDigemidAlerts] = useState(DIGEMID_ALERTS_INITIAL);
  // Por debajo de 640px el Inicio es otra pantalla (InicioMovil), no el Dashboard encogido.
  const esMovil = useEsMovil();
  // Tema por VERTICAL del build: llave y default declarados por el rubro
  // (farmacia: clinical/botica_theme; market: requiem/market_theme_v1).
  const buildVertical = getActiveVertical();
  const [view, setView, routeParams, vistaPendiente] = useHashRoute("pos", ROUTE_IDS, {
    pathFor: buildVertical.pathFor,
    viewForPath: buildVertical.viewForPath,
    // matchPath resuelve patrones (/creditos/cliente/2 → {id:'2'}). Sin él, un
    // path con parámetro no encontraba su patrón y el router caía al home.
    // En MICRO el hash puede ser jerárquico (#sales/123): microMatchPath lo
    // resuelve a { view:'sales', params:{id:'123'} } para que F5 restaure el
    // detalle. El matcher del vertical queda de fallback; fuera de micro esta
    // rama ni existe (mismo valor de siempre).
    matchPath: MICRO_MODE
      ? (raw) => microMatchPath(raw) || buildVertical.matchPath?.(raw)
      : buildVertical.matchPath,
    parentFor: buildVertical.parentFor,
    uriFor: buildVertical.uriFor,
    // viewFor lo usa setView para ir de id plano (fg_credito_cliente) a view
    // lógico y de ahí al path canónico. Sin él nunca escribía el path y la URL
    // se quedaba en el formato viejo.
    viewFor: buildVertical.viewFor,
  });
  const [theme, setTheme] = usePersistentState(buildVertical.theme.storageKey, buildVertical.theme.default);
  const [onboardingDone, setOnboardingDone] = usePersistentState(
    FULL_ONBOARDING_KEY,
    false,
  );
  const [onboardingChoice, setOnboardingChoice, onboardingChoiceLoaded] =
    usePersistentState(ONBOARDING_CHOICE_KEY, null);
  const [showGuideChoice, setShowGuideChoice] = useState(false);
  const [guideChoiceFromTopbar, setGuideChoiceFromTopbar] = useState(false);
  const [onboardingGuideMode, setOnboardingGuideMode] = useState("all");
  const [autoLaunchedOnboarding, setAutoLaunchedOnboarding] = useState(false);
  const [command, setCommand] = useState(false);
  const [showSystemOnboarding, setShowSystemOnboarding] = useState(false);
  const [activeMissionTour, setActiveMissionTour] = useState(null);
  const [pendingPosProduct, setPendingPosProduct] = useState(null); // product(s) injected by the assistant or diagnostics
  const [showRAGChat, setShowRAGChat] = useState(false);

  // Wire the custom event dispatched by SemanticDiagnosticsView / assistant → send product(s) to POS
  useEffect(() => {
    const handler = (e) => {
      const detail = e.detail || {};
      const productsToAdd = Array.isArray(detail.products)
        ? detail.products.filter(Boolean)
        : detail.product
          ? [detail.product]
          : [];
      if (productsToAdd.length) {
        setPendingPosProduct(
          productsToAdd.length === 1 ? productsToAdd[0] : productsToAdd,
        );
        navigate("pos");
      }
    };
    window.addEventListener("eule:add-to-pos", handler);
    // Tour de acción (Accesos → 🎯): si venimos de "Ver en la interfaz",
    // enmarca el control gobernado en cuanto la vista monta. El motor del
    // tour solo se baja si hay uno pendiente (misma clave que tourAccion.js).
    try {
      if (sessionStorage.getItem("pjg_tour_accion")) {
        import("./core/tourAccion.js").then((m) => m.iniciarTourAccion()).catch(() => {});
      }
    } catch { /* sin sessionStorage no hay tour pendiente */ }
    return () => window.removeEventListener("eule:add-to-pos", handler);
  }, []);

  // ── Alerta de vouchers de pago del cotizador ──────────────────────────────
  // El cliente adjunta su Yape/voucher por el enlace público; acá se avisa al
  // entrar y cada 5 min para que la bandeja de Cotizaciones se revise pronto
  // (esas cotizaciones son prioridad: ya están pagadas, falta convertirlas).
  useEffect(() => {
    if (!auth?.access_token) return;
    let ultimoAviso = 0;
    const revisar = async () => {
      try {
        const r = await apiFetch('/quotes/voucher-alerts');
        const n = Number(r?.count || 0);
        if (n > 0 && n !== ultimoAviso) {
          ultimoAviso = n;
          toast(`💰 ${n} cotización(es) con voucher de pago por revisar — bandeja de Cotizaciones.`, 'warning');
        }
        if (n === 0) ultimoAviso = 0;
      } catch { /* endpoint aún no desplegado o sin red: sin ruido */ }
    };
    revisar();
    const timer = setInterval(revisar, 5 * 60 * 1000);
    return () => clearInterval(timer);
  }, [auth?.access_token]);
  // FIX 2026-06-30: companies ahora se sincroniza con el backend
  // (GET/POST/PUT /companies) en lugar de vivir solo en localStorage.
  // localStorage se mantiene como caché/fallback offline para que la UI
  // no quede en blanco si el backend no responde momentáneamente, pero
  // la fuente de verdad real es la base de datos.
  // La huella compara SIN logo/fondo y con ''≡null: /companies y la copia de
  // app-state traen lo mismo con formas distintas y antes se reescribía la
  // copia (137 kB) en CADA arranque (plan 2.4).
  const [companies, setCompanies] = usePersistentState(COMPANIES_KEY, [], { huella: huellaEmpresas });
  // Se siembra con la compañía del login (disponible sincrónicamente desde
  // sessionStorage) en vez de '' — así, mientras el valor persistido real
  // llega desde /app-state (async), getActiveCompany() no cae por defecto
  // en companies[0] (la primera de la lista completa sin filtrar que
  // devuelve /companies, que puede no ser la del usuario), evitando el
  // parpadeo de productos de otra compañía al entrar al catálogo.
  const [activeCompanyId, setActiveCompanyIdState] = usePersistentState(
    ACTIVE_COMPANY_KEY,
    auth?.company?.id || '',
  );
  const [companiesLoaded, setCompaniesLoaded] = useState(false);
  const activeCompany = getActiveCompany(companies, activeCompanyId);
  const [publicCompany, setPublicCompany] = useState(null);

  // Espejo localStorage de companies/empresa activa. Los helpers no-React
  // (getTicketCfg y compañía) leen de ahí; tras migrar la persistencia a
  // /app-state nada lo escribía, y todo ticket impreso sin cfg explícito
  // salía con los DEFAULTS del sistema en vez de la empresa del cliente
  // (bug reportado en boticaate/emanuelpharma el 17/08/2026). No se escribe
  // con lista vacía: un espejo viejo-pero-bueno gana a uno vacío.
  useEffect(() => {
    if (Array.isArray(companies) && companies.length) saveCompanies(companies);
  }, [companies]);
  useEffect(() => {
    if (activeCompanyId) saveActiveCompanyId(activeCompanyId);
  }, [activeCompanyId]);
  const lastTenantResetKeyRef = useRef(null);

  // Al hacer F5 sin sesión, la compañía del dominio se resuelve de forma
  // asíncrona (/public/company). Hasta que llega, mostramos "Cargando…" en
  // vez del flash de "crear compañía". Si a los 5s aún no responde, dejamos
  // pasar la transición normal (que aterriza en login).
  const [bootTimedOut, setBootTimedOut] = useState(false);
  useEffect(() => {
    if (companiesLoaded) return;
    const t = setTimeout(() => setBootTimedOut(true), 5000);
    return () => clearTimeout(t);
  }, [companiesLoaded]);

  // Mantiene sincronizado el tenant que usa apiFetch con la empresa que el
  // usuario eligió en el switcher: sin esto, apiFetch seguía usando la
  // empresa del login para siempre (nunca cambiaba al navegar/cambiar de
  // empresa), causando que el filtro por compañía se "perdiera".
  useEffect(() => {
    setActiveCompanySlugForApi(activeCompany?.slug || publicCompany?.slug || '');
  }, [activeCompany?.slug, publicCompany?.slug]);

  // El tab del navegador toma la identidad del negocio (título + favicon
  // emoji del giro, animado): con veinte pestañas abiertas, esta se encuentra.
  useEffect(() => {
    aplicarMarcaTab(activeCompany || publicCompany);
  }, [activeCompany?.id, publicCompany?.id, activeCompany?.loginGiro, publicCompany?.loginGiro]);

  // Sesión caducada: apiFetch emite este evento cuando el backend responde
  // 401 con un token que teníamos. Mostramos un aviso y, al aceptar, se
  // limpia la sesión y la app cae al login.
  useEffect(() => {
    const onExpired = () => {
      if (getStoredAuth()?.access_token) return; // aún válido en otro flujo
      setSessionExpired(true);
    };
    window.addEventListener('eule:session-expired', onExpired);
    return () => window.removeEventListener('eule:session-expired', onExpired);
  }, []);

  // Login en Qwik (core/loginQwik.js): si la sesión se pierde con la app
  // abierta —cerrar sesión, «volver a entrar» tras caducar— se va al login
  // ligero en vez de pintar LoginView. Al arrancar sin sesión ni siquiera se
  // llega aquí: el script incrustado en index.html redirige antes de bajar el
  // bundle. Con LOGIN_QWIK=0, sin red o si el login Qwik devolvió el control,
  // no hace nada y se ve LoginView como siempre.
  useEffect(() => {
    if (auth?.access_token || handoff || sessionExpired) return;
    irALoginQwik(window, import.meta.env.BASE_URL);
  }, [auth?.access_token, handoff, sessionExpired]);

  // Al cambiar de tenant, limpiar snapshots compartidos para evitar que una
  // vista pinte datos de la compañía anterior mientras llega su fetch propio
  // o el refresco global. Esto no reemplaza el fetch por vista, pero corta
  // el flash cross-tenant más peligroso.
  useEffect(() => {
    if (!auth?.access_token || !companiesLoaded) return;
    const tenantKey = String(activeCompanyId || activeCompany?.slug || auth?.company?.id || '');
    if (!tenantKey) return;
    if (lastTenantResetKeyRef.current === tenantKey) return;
    lastTenantResetKeyRef.current = tenantKey;
    setProducts([]);
    setSales([]);
    setPurchases([]);
    setDigemidAlerts([]);
    setCashSession({ status: "closed" });
  }, [
    auth?.access_token,
    companiesLoaded,
    activeCompanyId,
    activeCompany?.slug,
    auth?.company?.id,
  ]);

  // Carga inicial de compañías desde el backend.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        if (auth?.access_token) {
          const list = await apiFetch("/companies");
          if (cancelled) return;
          setPublicCompany(null);
          if (Array.isArray(list)) {
            setCompanies(list.filter(Boolean));
            const stillExists = list.some((c) => c.id === activeCompanyId);
            if (!stillExists) {
              try {
                const current = await apiFetch("/companies/current");
                if (!cancelled && current?.id) setActiveCompanyIdState(current.id);
                else if (!cancelled) setActiveCompanyIdState(list[0]?.id || '');
              } catch {
                if (!cancelled) setActiveCompanyIdState(list[0]?.id || '');
              }
            }
          }
        } else {
          try {
            const current = await apiFetch("/public/company");
            if (!cancelled && current?.id) {
              setPublicCompany(current);
              setCompanies([current]);
              setActiveCompanyIdState('');
            } else if (!cancelled) {
              setPublicCompany(null);
              setCompanies([]);
              setActiveCompanyIdState('');
            }
          } catch {
            if (!cancelled) {
              setPublicCompany(null);
              setCompanies([]);
              setActiveCompanyIdState('');
            }
          }
        }
      } catch (e) {
        // Backend no disponible: seguimos con lo que haya en localStorage.
      } finally {
        if (!cancelled) setCompaniesLoaded(true);
      }
    })();
    return () => { cancelled = true; };
  }, [auth?.access_token, activeCompanyId]);

  const switchCompany = (id) => {
    setActiveCompanyIdState(id);
    const target = asArray(companies).find((c) => c.id === id);
    // Fijar el slug del tenant ANTES de refrescar las microapps activas para
    // que /apphub/installed consulte la empresa correcta (evita sidebar obsoleto).
    try { setActiveCompanySlugForApi(target?.slug || ''); } catch {}
    try { window.dispatchEvent(new CustomEvent('microhub:changed')); } catch {}
    toast(`Empresa activa: ${target?.nombreComercial || id}`);
  };

  const upsertCompany = async (company) => {
    const normalized = { ...COMPANY_TEMPLATE, ...company };

    // Actualización optimista en estado local para que la UI responda
    // de inmediato; luego se confirma/corrige con la respuesta del server.
    setCompanies((prev) => {
      const list = asArray(prev).length ? asArray(prev) : [];
      const exists = list.find((c) => c.id === company.id);
      return exists
        ? list.map((c) => (c.id === company.id ? normalized : c))
        : [...list, normalized];
    });

    try {
      const isCreate = !company.id || /^comp-\d+$/.test(String(company.id));
      const saved = isCreate
        ? await apiFetch("/companies", { method: "POST", body: JSON.stringify(normalized) })
        : await apiFetch(`/companies/${company.id}`, { method: "PUT", body: JSON.stringify(normalized) });

      if (saved?.id) {
        setCompanies((prev) => {
          const list = asArray(prev);
          const withoutTemp = list.filter((c) => c.id !== company.id || c.id === saved.id);
          const exists = withoutTemp.find((c) => c.id === saved.id);
          return exists
            ? withoutTemp.map((c) => (c.id === saved.id ? saved : c))
            : [...withoutTemp, saved];
        });
        if (isCreate) setActiveCompanyIdState(saved.id);
      }
      return saved;
    } catch (e) {
      toast(
        e?.message || "No se pudo guardar la empresa en el servidor. Los cambios quedaron solo en este dispositivo.",
        "warning",
      );
      return normalized;
    }
  };

  const deleteCompany = async (id) => {
    const list = asArray(companies).length
      ? asArray(companies)
      : [];
    if (list.length <= 1) {
      toast("No puedes eliminar la única empresa.", "warning");
      return;
    }
    try {
      await apiFetch(`/companies/${id}`, { method: "DELETE" });
    } catch (e) {
      toast(e?.message || "No se pudo eliminar la empresa en el servidor.", "warning");
      return;
    }
    setCompanies((prev) => {
      const next = asArray(prev).filter((c) => c.id !== id);
      if (activeCompanyId === id && next[0])
        setActiveCompanyIdState(next[0].id);
      return next;
    });
  };
  const { toasts, add: toast } = useToast();

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  // Rediseño INNOMAX 2026-08-31: el default del vertical servicio pasó de
  // 'elegant' (oscuro) a 'clinical' (claro). Quien nunca ELIGIÓ tema quedó con
  // el default viejo persistido — se migra UNA vez; si vuelve a elegir oscuro
  // en Configuración, se respeta para siempre (la marca de migración lo evita).
  useEffect(() => {
    if (buildVertical?.id !== 'servicio') return;
    try {
      if (theme === 'elegant' && !localStorage.getItem('servicio_theme_migrated_v1')) {
        localStorage.setItem('servicio_theme_migrated_v1', '1');
        setTheme('clinical');
      }
    } catch {}
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Toast GLOBAL cuando la extensión detecta alertas DIGEMID nuevas: se dispara
  // aunque el usuario no esté en la vista de Alertas (la sincronización corre en
  // segundo plano cada 5 min). Escucha DIGEMID_SYNC_DONE que emite el userscript.
  useEffect(() => {
    const onMsg = (e) => {
      // Sólo mensajes de ESTA página (auditoría 13-09-2026 · B-01). Sin esto,
      // cualquier pestaña o marco que tuviera una referencia a esta ventana
      // podía simular los avisos internos de la app.
      if (e.source !== window || e.origin !== window.location.origin) return;
      if (!e || !e.data || e.data.type !== 'DIGEMID_SYNC_DONE') return;
      const imported = Number(e.data.imported) || 0;
      const blocked = Number(e.data.blocked) || 0;
      const ok = e.data.ok !== false;
      // Historial de sincronizaciones (para la pestaña "Sincronizaciones"): se
      // registra TODA corrida — con o sin alertas nuevas — para evidenciar que
      // DIGEMID sigue respondiendo (sin baneo). Se conservan las últimas 50.
      try {
        const log = JSON.parse(localStorage.getItem('digemid_sync_history') || '[]');
        log.unshift({ ts: Date.now(), ok, imported, blocked, message: String(e.data.message || '') });
        localStorage.setItem('digemid_sync_history', JSON.stringify(log.slice(0, 50)));
      } catch { /* noop */ }
      if (imported > 0) {
        toast(
          `🚨 ${imported} nueva(s) alerta(s) DIGEMID` +
            (blocked > 0 ? ` · ${blocked} lote(s) bloqueado(s) en tu inventario` : ' — revisa el módulo de Alertas'),
          'warning'
        );
      }
    };
    window.addEventListener('message', onMsg);
    return () => window.removeEventListener('message', onMsg);
  }, [toast]);

  const persistOnboardingChoice = useCallback(
    (mode, extra = {}) => {
      setOnboardingChoice((prev) => ({
        ...(prev && typeof prev === "object" ? prev : {}),
        mode,
        source: "first_login",
        selectedAt: prev?.selectedAt || new Date().toISOString(),
        completed: false,
        persistedIn: "app-state",
        ...extra,
      }));
    },
    [setOnboardingChoice],
  );

  const completeOnboarding = useCallback(
    (mode = onboardingChoice?.mode || onboardingGuideMode || "all") => {
      setOnboardingDone(true);
      setOnboardingChoice((prev) => ({
        ...(prev && typeof prev === "object" ? prev : { mode }),
        mode: prev?.mode || mode,
        completed: true,
        completedAt: new Date().toISOString(),
        persistedIn: "app-state",
      }));
    },
    [
      onboardingChoice?.mode,
      onboardingGuideMode,
      setOnboardingChoice,
      setOnboardingDone,
    ],
  );

  const launchQuickGuide = useCallback(
    (fromSelection = false) => {
      if (fromSelection)
        persistOnboardingChoice("quick", {
          startedAt: new Date().toISOString(),
        });
      setShowGuideChoice(false);
      setShowSystemOnboarding(false);
      setOnboardingGuideMode("quick");
      setAutoLaunchedOnboarding(true);
      navigate("catalog");
      cargarGuiaPrimerIngreso()
        .then(({ QUICK_GUIDE_MISSION }) => setTimeout(() => setActiveMissionTour(QUICK_GUIDE_MISSION), 220))
        .catch(() => {});
    },
    [persistOnboardingChoice, setView],
  );

  const launchStructuredGuide = useCallback(
    (mode, fromSelection = false) => {
      if (fromSelection)
        persistOnboardingChoice(mode, { startedAt: new Date().toISOString() });
      setShowGuideChoice(false);
      setActiveMissionTour(null);
      setOnboardingGuideMode(mode === "complete" ? "complete" : "all");
      setAutoLaunchedOnboarding(true);
      setShowSystemOnboarding(true);
    },
    [persistOnboardingChoice],
  );

  const handleFirstGuideChoice = useCallback(
    (mode) => {
      if (mode === "quick") {
        launchQuickGuide(true);
        return;
      }
      launchStructuredGuide(mode, true);
    },
    [launchQuickGuide, launchStructuredGuide],
  );

  const handleGuideChoiceFromTopbar = useCallback(
    (mode) => {
      setGuideChoiceFromTopbar(false);
      if (mode === "quick") {
        launchQuickGuide(false);
        return;
      }
      launchStructuredGuide(mode, false);
    },
    [launchQuickGuide, launchStructuredGuide],
  );

  useEffect(() => {
    if (
      !auth?.access_token ||
      !onboardingChoiceLoaded ||
      onboardingDone === true
    ) {
      setShowGuideChoice(false);
      return;
    }
    // Only auto-launch if the user explicitly clicked the guide button this session
    setShowGuideChoice(false);
  }, [
    auth?.access_token,
    onboardingChoiceLoaded,
    onboardingDone,
    onboardingChoice?.mode,
    autoLaunchedOnboarding,
    launchQuickGuide,
    launchStructuredGuide,
  ]);

  useEffect(() => {
    // Espera a que companies/activeCompanyId terminen de resolverse antes de
    // pedir datos: si se dispara antes, el header X-Tenant-Slug sale vacío o
    // apunta a la compañía anterior y la lista queda sin filtrar por
    // compañía hasta un F5 (que sí tiene activeCompanyId listo en
    // localStorage de forma síncrona). También se re-dispara al cambiar de
    // compañía (switchCompany) para refrescar los datos con el nuevo tenant.
    if (!auth?.access_token || !companiesLoaded) return;
    // O6 — primero lo último conocido, luego lo fresco: el POS y la caja se
    // pintan con la copia de IndexedDB (≤ 30 ms) mientras llega la red, con el
    // aviso «Actualizando stock…» para que nadie venda con stock viejo sin
    // saberlo (el servidor igual valida el stock al cobrar).
    let llegoFresco = false;
    let vivo = true;
    Shared.apiCopiaGuardada("/products?with_lots_stock=1").then((copia) => {
      if (!vivo || llegoFresco || !Array.isArray(copia) || !copia.length) return;
      setProducts((prev) => (Array.isArray(prev) && prev.length ? prev : normalizeProductRows(copia)));
      setPosDeCopia(true);
    });
    Shared.apiCopiaGuardada("/cash/current").then((c) => {
      if (!vivo || llegoFresco || !c || c.status !== "open") return;
      setCashSession((prev) => (prev?.status === "open" ? prev : {
        ...c,
        openingAmount: c.opening_amount,
        openedAt: c.opened_at,
        openedBy: c.opened_by_name,
      }));
    });
    // El POS ya tiene catálogo en pantalla: si es la vista de aterrizaje, se
    // abre la puerta de la precarga (core/vistaLista.js).
    const posListo = () => requestAnimationFrame(() => setTimeout(() => marcarVistaLista("pos"), 0));
    Promise.allSettled([
      apiFetch("/products?with_lots_stock=1"),
      apiFetch("/sales?limit=100"),
      apiFetch("/cash/current"),
      apiFetch("/purchases"),
      // Alertas DIGEMID: solo en rubros con esa capacidad (farmacia).
      buildVertical.capabilities.digemid ? apiFetch("/digemid-alerts") : Promise.resolve([]),
    ])
      .then(async (results) => {
        llegoFresco = true;
        if (vivo) setPosDeCopia(false);
        const [productsRes, salesRes, cashRes, purchasesRes, alertsRes] =
          results;
        // POS offline: la copia de cada GET ya la guarda apiFetch en IndexedDB
        // (apicache:…) y, sin red, apiFetch devuelve ESA copia. Las copias
        // aparte (`products:`, `sales:`, `digemid_alerts:`) duplicaban ~600 kB
        // y se reescribían en cada cambio (plan O5): ya no se guardan. Se
        // siguen LEYENDO por si un equipo solo tiene las de una versión vieja.
        const snapScope = String(activeCompanyId || "default");
        if (
          productsRes.status === "fulfilled" &&
          Array.isArray(productsRes.value)
        ) {
          setProducts(normalizeProductRows(productsRes.value));
        } else {
          const cachedProducts = await loadSnapshot("products", snapScope);
          if (Array.isArray(cachedProducts) && cachedProducts.length)
            setProducts(cachedProducts);
        }
        // Ventas: la lista del servidor (o su copia) + las de la cola offline
        // que aún no llegan al servidor, para que el cajero las vea al reabrir
        // el POS sin red (antes solo se mezclaban si NO había copia).
        const queued = await listQueuedSales().catch(() => []);
        const pendientesDeCola = (base) => queued
          .filter((q) => q.status !== "synced" && q.draft)
          .filter((q) => !base.some((s) => String(s.client_uuid || s.id) === String(q.local_id)))
          .map((q) => ({
            ...q.draft,
            id: q.local_id,
            client_uuid: q.local_id,
            status: "pendiente_sync",
            offlinePending: true,
          }));
        if (salesRes.status === "fulfilled" && Array.isArray(salesRes.value)) {
          const normalizedSales = salesRes.value
            .map(normalizeSalePayload)
            .filter(Boolean);
          setSales([...pendientesDeCola(normalizedSales), ...normalizedSales]);
        } else {
          const cachedSales = await loadSnapshot("sales", snapScope);
          const base = Array.isArray(cachedSales) ? cachedSales : [];
          const merged = [...pendientesDeCola(base), ...base];
          if (merged.length) setSales(merged);
        }
        if (cashRes.status === "fulfilled" && cashRes.value) {
          const c = cashRes.value;
          saveSnapshot("cash", snapScope, c);
          setCashSession(
            c.status === "open"
              ? {
                  ...c,
                  openingAmount: c.opening_amount,
                  openedAt: c.opened_at,
                  openedBy: c.opened_by_name,
                }
              : { status: "closed" },
          );
        } else {
          const cachedCash = await loadSnapshot("cash", snapScope);
          if (cachedCash && cachedCash.status === "open") {
            setCashSession({
              ...cachedCash,
              openingAmount: cachedCash.opening_amount,
              openedAt: cachedCash.opened_at,
              openedBy: cachedCash.opened_by_name,
              fromOfflineCache: true,
            });
          }
        }
        if (
          purchasesRes.status === "fulfilled" &&
          Array.isArray(purchasesRes.value)
        )
          setPurchases(purchasesRes.value);
        if (alertsRes.status === "fulfilled" && Array.isArray(alertsRes.value)) {
          setDigemidAlerts(alertsRes.value);
        } else {
          // Sin red: alertas DIGEMID sincronizadas desde el último snapshot.
          const cachedAlerts = await loadSnapshot("digemid_alerts", snapScope);
          if (Array.isArray(cachedAlerts) && cachedAlerts.length)
            setDigemidAlerts(cachedAlerts);
        }
        posListo();
      })
      .catch(() => { posListo(); });
    return () => { vivo = false; };
  }, [auth?.access_token, companiesLoaded, activeCompanyId]);

  // POS offline: arranca el drenador de la cola de ventas (se dispara al
  // volver la conexión, cada minuto y al entrar aquí con sesión activa).
  // En modo MICRO no hay cola offline ni heartbeat: no se arranca nada.
  useEffect(() => {
    if (!auth?.access_token || MICRO_MODE) return;
    startOfflineSaleSync(apiFetch);
    // Heartbeat: pinga /api/health para saber el estado real de conexión y
    // detectar la reconexión aunque no haya peticiones en curso.
    startNetworkHeartbeat(`${Shared.API_BASE || '/api'}/health`);
  }, [auth?.access_token]);

  // POS offline: precarga PROACTIVA de los datos del año en curso (catálogo,
  // ventas, compras, reportes, alertas, etc.) para poder abrir cualquier
  // sección sin internet aunque no se haya visitado antes. Espera a tener
  // empresa resuelta para que el caché use el tenant correcto.
  useEffect(() => {
    if (!auth?.access_token || !companiesLoaded || MICRO_MODE) return;
    const start = () => startOfflineDataPrefetch(apiFetch, {
      onProgress: (p) => setOfflinePrefetch(p),
      // El POS pide las series con ?company_ruc=: misma URL, misma copia.
      companyRuc: activeCompany?.ruc || '',
      // Lo que App o la vista abierta ya bajaron hace menos de un minuto (el
      // catálogo, la caja, los clientes del POS…) ya está en el caché: no se
      // vuelve a pedir.
      isFresh: (url) => Shared.apiGetFreshWithin(url, 60000),
      // O4: los reportes de ventas (mes en curso) solo para quien los ve. Se
      // evalúa al armar la segunda tanda, cuando los permisos ya llegaron.
      puedeReportes: () => !!permisosRef.current?.canAccess?.('reports'),
      // O3: registro de la última precarga completa de ESTE ámbito.
      alcance: Shared.apiAlcanceOffline(),
      etagDe: (url) => Shared.apiEtagDe(url),
      // Nada se baja antes de que la vista de aterrizaje pinte sus datos; la
      // tanda del POS sí, si se aterriza en el POS (son sus mismas URLs).
      esperarPos: () => (aterrizaEnPos.current ? null : esperarVistaLista()),
      esperarResto: esperarVistaLista,
    });
    start();
    // Al volver la conexión, retoma la precarga si había quedado incompleta.
    // 'eule:network-up' lo emite apiFetch cuando una petición real vuelve a
    // responder (más confiable que el evento 'online' del navegador).
    window.addEventListener('online', start);
    window.addEventListener('eule:network-up', start);
    return () => {
      window.removeEventListener('online', start);
      window.removeEventListener('eule:network-up', start);
    };
  }, [auth?.access_token, companiesLoaded]);

  // Cuando una venta offline logra sincronizarse, el registro provisional de
  // la lista se reemplaza por la venta real del backend (número asignado).
  useEffect(() => {
    const onSynced = (ev) => {
      const { local_id, sale } = ev.detail || {};
      if (!local_id) return;
      const normalized = sale ? normalizeSalePayload(sale) : null;
      setSales((prev) =>
        asArray(prev).map((s) =>
          s.offlinePending && String(s.client_uuid || s.id) === String(local_id)
            ? { ...(normalized || s), offlinePending: false }
            : s,
        ),
      );
      // Con la venta ya en el servidor, el stock real cambió: se refresca
      // para reconciliar el descuento optimista local con el FEFO real.
      apiFetch("/products?with_lots_stock=1")
        .then((res) => {
          if (Array.isArray(res)) setProducts(normalizeProductRows(res));
        })
        .catch(() => {});
    };
    window.addEventListener(OFFLINE_SALE_SYNCED_EVENT, onSynced);
    return () => window.removeEventListener(OFFLINE_SALE_SYNCED_EVENT, onSynced);
  }, []);

  // El buscador del POS debe reflejar productos/stock nuevos sin depender de
  // un re-login o F5 — se refresca solo cada 30s mientras haya sesión activa.
  useEffect(() => {
    if (!auth?.access_token || !companiesLoaded) return;
    const interval = setInterval(() => {
      // Con ventas offline pendientes NO se refresca desde el servidor: el
      // stock remoto aún no las descuenta y pisaría el descuento local
      // (ventana de sobreventa). Al drenar la cola se refresca solo.
      getQueueCounts()
        .then((c) => {
          if (c.pending > 0) return null;
          return apiFetch("/products?with_lots_stock=1").then((res) => {
            if (Array.isArray(res)) setProducts(normalizeProductRows(res));
          });
        })
        .catch(() => {});
      // 45 s en vez de 30: el catálogo completo con stock por lotes es la
      // petición más pesada que hace la aplicación en reposo. No se pausa con
      // la pestaña oculta a propósito, para que el modo sin conexión encuentre
      // datos frescos si se corta el enlace mientras el usuario no mira.
    }, 45000);
    return () => clearInterval(interval);
  }, [auth?.access_token, companiesLoaded, activeCompanyId]);

  const logout = useCallback(async () => {
    try {
      await apiFetch("/auth/logout", { method: "POST" });
    } catch {}
    setStoredAuth(null);
    clearSunatAccessToken();
    // Barrido explícito: las tres claves que se escribían hasta el 13-09-2026
    // siguen en los navegadores que ya las tienen, y el POS de una botica lo
    // comparten varias personas. Se borran aunque esta versión no las escriba.
    try {
      ['access_token', 'token', 'user'].forEach((k) => localStorage.removeItem(k));
      sessionStorage.removeItem('pjg_sa_key');
    } catch {}
    // Y el almacén sin conexión: guarda el padrón de clientes con DNI y
    // teléfono, ventas y usuarios de la empresa. En el PC de la botica lo usa
    // la siguiente persona que entre (auditoría 13-09-2026 · M-04).
    try { const m = await import('./core/offlineStore.js'); await m.kvClear(); } catch {}
    olvidarEtags();
    setAuth(null);
  }, []);

  useEffect(() => {
    const handler = (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setCommand(true);
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, []);

  // Disuasivo de clic derecho / atajos de inspección. Esto NO es seguridad
  // real: en una SPA todo el JS ya viaja al navegador y DevTools siempre
  // puede abrirse por el menú del navegador. Solo desalienta copiado casual.
  useEffect(() => {
    const blockContextMenu = (e) => e.preventDefault();
    const blockDevtoolsKeys = (e) => {
      const key = e.key?.toUpperCase();
      if (key === "F12") { e.preventDefault(); return; }
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && ["I", "J", "C"].includes(key)) { e.preventDefault(); return; }
      // macOS: Chrome/Safari abren DevTools con Cmd+Opt+I/J/C (y Cmd+Opt+U el código fuente)
      if (e.metaKey && e.altKey && ["I", "J", "C", "U"].includes(key)) { e.preventDefault(); return; }
      if ((e.ctrlKey || e.metaKey) && key === "U") { e.preventDefault(); }
    };
    document.addEventListener("contextmenu", blockContextMenu);
    document.addEventListener("keydown", blockDevtoolsKeys);
    return () => {
      document.removeEventListener("contextmenu", blockContextMenu);
      document.removeEventListener("keydown", blockDevtoolsKeys);
    };
  }, []);

  // ── Permisos y vista segura (deben estar antes de cualquier return condicional) ─
  const operationMode = activeCompany?.inventory_operation_mode || 'simple';
  const [customRolePermissions, setCustomRolePermissions] = useState(null);
  useEffect(() => {
    if (!auth?.access_token) return;
    apiFetch('/role-permissions').then((m) => {
      setCustomRolePermissions(m);
      setCustomPermissions(m); // el singleton que consumen Sidebar y vistas
    }).catch(() => {});
  }, [auth?.access_token]);
  // Vista previa de rol (Simulador de Roles): si hay un rol en preview, el
  // usuario EFECTIVO para pintar el sistema lleva ese rol (id/nombre/empresa
  // intactos). Se lee una vez; entrar/salir de la vista previa recarga la app.
  const previewRole = React.useMemo(() => getPreviewRole(), []);
  const effectiveUser = React.useMemo(
    () => (previewRole && auth?.user ? { ...auth.user, role: previewRole } : auth?.user),
    [auth?.user, previewRole],
  );
  const permissions = usePermission(effectiveUser, customRolePermissions);
  permisosRef.current = permissions;

  // ── Sucursal activa (multi-sucursal, FASE 2) ────────────────────────────
  // Carga branches + gate post-login. Con empresa de 1 sucursal NO aparece
  // nada (BranchSwitcher devuelve null y el gate no se abre). La sucursal
  // viaja en X-Branch-Id en cada apiFetch (shared.jsx). sessionKey: re-preguntar
  // al cambiar de empresa, no en cada F5.
  const branchGate = useBranchGate({
    enabled: !!auth?.access_token,
    sessionKey: String(activeCompanyId || auth?.company?.id || ''),
  });
  // branch_ids del usuario para la sanitización del gate (null = todas las
  // sucursales de la empresa). En window porque el gate vive en otro módulo.
  useEffect(() => {
    try { window.__pjgUserBranchIds = auth?.user?.branch_ids ?? null; } catch {}
  }, [auth?.user?.branch_ids]);
  const activeBranchId = getActiveBranchId();
  // Al cambiar de sucursal (píldora o gate) recargar la vista activa: ventas,
  // caja y reportes leen con el nuevo X-Branch-Id. El reload pasa por un
  // tick de estado para no depender de los efectos internos de cada vista.
  const [branchTick, setBranchTick] = useState(0);
  useEffect(() => {
    const onBranch = () => setBranchTick(t => t + 1);
    window.addEventListener('branch:changed', onBranch);
    return () => window.removeEventListener('branch:changed', onBranch);
  }, []);

  // Vigilancia en tiempo real de la sesión de SOPORTE: si el titular la cierra
  // desde el link del WhatsApp de aviso, el token queda revocado y /auth/me
  // responde 401 → mostramos el modal con cuenta regresiva. Solo se activa para
  // el usuario pjgsoporte (sin sondeo para el resto).
  const [soporteCerrado, setSoporteCerrado] = useState(false);
  useEffect(() => {
    const esSoporte = String(auth?.user?.email || '').toLowerCase() === 'pjgsoporte';
    if (!auth?.access_token || !esSoporte) return undefined;
    const id = setInterval(async () => {
      const r = await verificarSesionActiva();
      if (r.status === 401) { setSoporteCerrado(true); clearInterval(id); }
    }, 12000);
    return () => clearInterval(id);
  }, [auth?.access_token, auth?.user?.email]);
  // VERTICAL activo (rubro): declara sidebar, URIs, capacidades y asistente.
  // marketMode se conserva como acceso rápido a las capacidades para las
  // vistas ya cableadas (POS, catálogo, reportes).
  const activeVertical = getActiveVertical(auth?.company || activeCompany);
  const marketMode = isMarketMode(auth?.company || activeCompany);
  // Apps del MicroHub activas en la empresa (gating de ítems `microapp`).
  const activeMicroApps = useActiveMicroApps(!!auth?.access_token);

  // ── Campana de cobranza (app «Frigorífico v2») ──────────────────────────
  // Clientes con deuda VENCIDA y sin recordatorio en 7 días: aviso al entrar
  // y cada 10 min. Solo con la app v2 activa — pausarla apaga el aviso.
  useEffect(() => {
    if (!auth?.access_token || !activeMicroApps.includes('frigorifico-v2')) return;
    let ultimo = 0;
    const revisar = async () => {
      try {
        const r = await apiFetch('/receivables/recordatorio-alertas');
        const n = Number(r?.count || 0);
        if (n > 0 && n !== ultimo) {
          ultimo = n;
          toast(`🔔 ${n} cliente(s) con deuda vencida y sin recordatorio reciente — revisa Créditos y cobranzas.`, 'warning');
        }
        if (n === 0) ultimo = 0;
      } catch { /* endpoint aún no desplegado o sin red */ }
    };
    revisar();
    const timer = setInterval(revisar, 10 * 60 * 1000);
    return () => clearInterval(timer);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [auth?.access_token, activeMicroApps.join(',')]);
  const allowedViews = [
    ...activeVertical.navItems.filter(item => {
      // Ítems ocultos (hidden) NO van al sidebar (lo filtra AppShell), pero sí
      // son ruteables por URL cuando el rol los tiene: p.ej. la ficha del
      // paciente historia_clinica/:id o el detalle de crédito.
      // Ítems `advanced` se ocultan en modo simple (dato del vertical);
      // los permisos se evalúan sobre la vista lógica (item.view).
      if (operationMode === 'simple' && item.advanced) return false;
      // Ítems de microapp: solo si su app está instalada+activa.
      if (item.microapp && !activeMicroApps.includes(item.microapp)) return false;
      return permissions.canAccess(item.view || item.id);
    }).map(item => item.id),
    ...activeVertical.reportsSubmenu.filter(item => permissions.canAccess(item.view || item.id)).map(item => item.id),
    // Apps instaladas que este vertical no lista en su menú (ver microAppExtras).
    ...microAppExtras(activeVertical.navItems, activeMicroApps).filter(item => permissions.canAccess(item.view || item.id)).map(item => item.id),
  ];
  // Alias de vistas que ya no navegan en este build. En la versión completa el
  // cuaderno `fiado` está oculto (solo navega en MICRO) y su sustituto es
  // «Créditos y cobranzas». Sin este alias, entrar por #fiado —un marcador, un
  // enlace viejo o el hash que quedó guardado— caía al dashboard SIN avisar, y
  // el usuario concluía que el módulo no le deja hacer seguimiento (reportado
  // el 26/08/2026 sobre un crédito recién registrado). Mandarlo al módulo que
  // lo reemplazó es lo único que responde a su intención.
  // Accesos y Simulador ahora son PESTAÑAS de «Usuarios y accesos»: sus ids
  // viejos siguen aterrizando ahí (con la pestaña correcta preseleccionada).
  const ALIAS_EQUIPO = { accesos_roles: 'users_roles', role_simulator: 'users_roles' };
  const viewRequested = ALIAS_EQUIPO[view]
    ? 'users_roles'
    : (!MICRO_MODE && view === 'fiado')
      ? (activeVertical.uriFor('creditos_hub') || view)
      : view;
  const homeView = allowedViews.includes(activeVertical.home) ? activeVertical.home : allowedViews[0] || activeVertical.home;
  // ¿La ruta EXISTE en este build? (aunque el rol no la tenga). Una ruta
  // inexistente se manda al inicio; una existente sin permiso muestra la
  // pantalla «No autorizado» conservando la URL (F5/atrás siguen sirviendo).
  const rutaConocida = ROUTE_IDS.includes(viewRequested)
    || activeVertical.navItems.some(i => i.id === viewRequested)
    || activeVertical.reportsSubmenu.some(i => i.id === viewRequested);
  // Mientras no se sabe quién es el usuario ni qué microapps tiene, no se
  // juzga: en un F5 el primer render corre con datos a medio cargar.
  const navDefRequested = activeVertical.navItems.find(i => i.id === viewRequested) || NAV_ITEMS.find(n => n.id === viewRequested);
  const authzListo = !!effectiveUser && (!navDefRequested?.microapp || microAppsFetchedOnce());
  const noAutorizado = rutaConocida && !allowedViews.includes(viewRequested) && authzListo;
  const safeView = allowedViews.includes(viewRequested)
    ? viewRequested
    : (noAutorizado || !authzListo) ? viewRequested : homeView;
  // Vista LÓGICA que renderiza el router (mk_pos → pos, etc.) y navegación
  // que traduce ids lógicos a la URI del vertical (navigate('pos') → mk_pos).
  const logicalView = activeVertical.viewFor(safeView);
  const navigate = useCallback(
    // El 2º argumento es opcional: solo lo usan las vistas de detalle,
    // que llevan su id en el hash para sobrevivir a un F5.
    (id, params, opts) => setView(activeVertical.uriFor(id), params, opts),
    [setView, activeVertical],
  );

  // Vista de ATERRIZAJE (core/vistaLista.js): la precarga en segundo plano
  // (chunks del rol, overlays, service worker, tandas offline) espera a que
  // esta vista pinte sus datos. Se fija una vez, cuando ya se sabe a dónde
  // entra el usuario (pjg_view resuelto).
  useEffect(() => {
    if (!auth?.access_token || vistaPendiente || !effectiveUser) return;
    if (!aterrizaEnPos.fijada) {
      aterrizaEnPos.fijada = true;
      aterrizaEnPos.current = logicalView === "pos";
    }
    fijarVistaDeAterrizaje(logicalView);
  }, [auth?.access_token, vistaPendiente, effectiveUser, logicalView]);

  // (Hook: va ANTES de los return tempranos de login/CPE para no alterar el
  //  orden de hooks entre sesión cerrada y abierta.)
  // Vista de DETALLE sin id (miga, enlace roto, historial): al padre, sin
  // ensuciar el historial, en vez de una ficha vacía.
  useEffect(() => {
    if (!auth?.access_token || noAutorizado) return;
    if (navDefRequested?.detail && navDefRequested?.parent && !routeParams?.id) {
      navigate(navDefRequested.parent, undefined, { replace: true });
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [auth?.access_token, navDefRequested?.id, routeParams?.id, noAutorizado]);

  // ── Rutas jerárquicas: backward compatibility ───────────────────────────
  // Cuando el hash tiene un id plano (fg_creditos) que el vertical jerárquico
  // ya mapea a un path (/creditos), reescribe el hash al vuelo. Los params
  // query (?id=7&desde=…) se preservan. Nadie pierde su última pantalla.
  useEffect(() => {
    if (!activeVertical?.hasHierarchicalRoutes) return;
    const { base, params: q } = splitRoute(readRouteString());
    if (base && ROUTE_IDS.includes(base)) {
      // pathFor mapea view lógico → path; hay que resolver id plano → view lógico primero
      const logicalView = activeVertical.viewFor(base);
      const path = activeVertical.pathFor(logicalView || base);
      if (path && path !== base) {
        const params = { ...q };
        setView(base, Object.keys(params).length ? params : undefined, { replace: true });
      }
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeVertical]);

  // ── Rutas públicas CPE ────────────────────────────────────────────────────────
  // La detección se CONGELA al cargar la página (useState con inicializador):
  // antes se recalculaba en cada render, y el efecto de safeView de abajo
  // reescribía el hash "#/consulta" → vista del app en cuanto había sesión,
  // así que un usuario logueado que escaneaba el QR del ticket aterrizaba en
  // su POS en vez de la consulta pública (reportado 17/08/2026).
  const [isPublicCpeSearch] = useState(() => {
    // El prefijo de base (/emanuelpharma/, /boticaate/…) se descuenta ANTES de
    // comparar: sin esto, en una instancia por path el pathname es
    // «/emanuelpharma/consultar», no coincidía con la lista y el usuario
    // aterrizaba en el POS en vez de la consulta pública (reportado 29/08/2026).
    const base = publicBase().replace(/\/+$/, "");
    let path = String(window.location.pathname || "").replace(/\/+$/, "") || "/";
    if (base && base !== "" && path.startsWith(base)) {
      path = path.slice(base.length) || "/";
    }
    const pathNorm = path.startsWith("/") ? path : `/${path}`;
    const hashNorm = String(window.location.hash || "").replace(/\/+$/, "");
    const P = ["/consulta", "/consultar", "/consulta-cpe", "/cpe"];
    return P.includes(pathNorm) ||
      P.some((p) => hashNorm === `#${p}` || hashNorm.startsWith(`#${p}?`));
  });

  useEffect(() => {
    if (isPublicCpeSearch) return; // la página pública no navega el app
    if (!auth?.access_token) return;
    // Vista de arranque aún sin decidir (plan 2.1): no se redirige a ningún lado.
    if (vistaPendiente) return;
    if (view === safeView) return;
    // Ids viejos de Equipo y accesos → misma vista con la pestaña en la ruta.
    if (ALIAS_EQUIPO[view]) {
      setView('users_roles', view === 'accesos_roles' ? { id: 'accesos' } : { id: 'simulador' }, { replace: true });
      return;
    }
    // Sin permiso se conserva la URL (pantalla «No autorizado»); solo una ruta
    // inexistente o un alias (fiado → créditos) se reescriben.
    if (noAutorizado) return;
    setView(safeView, undefined, { replace: true });
  }, [auth?.access_token, safeView, setView, view, isPublicCpeSearch, noAutorizado, vistaPendiente]); // eslint-disable-line react-hooks/exhaustive-deps

  // ── Vistas del ROL, bajadas sin ejecutar, tras pintar (plan 2.2 / O8) ────
  // Antes se hacía import() de las 182 vistas de todos los rubros (y se
  // EJECUTABAN) antes incluso de pintar el tablero. Ahora: solo las vistas que
  // este rol puede abrir en el menú de este rubro, después del primer pintado y
  // con el navegador ocioso; las guarda el service worker (o el caché HTTP con
  // <link rel=prefetch>) y no se ejecutan hasta que se abren. Una vista que no
  // alcanzó a bajarse sigue cayendo en ViewErrorBoundary sin conexión.
  const vistasDelRol = allowedViews.join(',');
  const permisosListos = customRolePermissions !== null && microAppsFetchedOnce();
  useEffect(() => {
    if (!auth?.access_token || MICRO_MODE || vistaPendiente) return undefined;
    // Sin la lista de permisos se espera (con tope): precargar con la lista de
    // fábrica bajaría vistas que el rol personalizado no tiene.
    const t = setTimeout(() => programarPrecargaDeVistas(vistasDelRol.split(',').filter(Boolean)), permisosListos ? 0 : 6000);
    return () => clearTimeout(t);
  }, [auth?.access_token, vistasDelRol, permisosListos, vistaPendiente]);

  // Logo del ticket como dataURL (memoria + IndexedDB) para imprimir sin red
  // cuando el backend ya no manda el base64 (plan 2.4).
  useEffect(() => {
    if (!auth?.access_token || !activeCompany?.logoUrl || activeCompany?.logoData) return;
    trasVistaLista(() => { precargarLogoTicket(activeCompany).catch(() => {}); });
  }, [auth?.access_token, activeCompany?.logoUrl, activeCompany?.logoData]); // eslint-disable-line react-hooks/exhaustive-deps

  const publicHost = String(window.location.hostname || "").toLowerCase();
  const isPublicHost = [
    "boticalima.pjgfactsalud.com.pe",
    "demo.pjgfactsalud.com.pe",
  ].includes(publicHost);

  if (isPublicCpeSearch)
    return (
      <Suspense
        fallback={
          <section className="panel">
            <p className="muted">Cargando consulta pública...</p>
          </section>
        }
      >
        <PublicCpeSearchView />
      </Suspense>
    );

  // El dominio principal (apex) es el login "genérico": no debe verse
  // atado a la marca de "pjg" específicamente (aunque técnicamente sea la
  // compañía resuelta por domain_alias) — se ve neutral, a tono con la
  // landing oscura, y quien entre con credenciales de otra compañía se
  // redirige a su propio subdominio (ver LoginView).
  // El build market tiene su PROPIO login (claro, lila/dorado) aunque se
  // sirva bajo el dominio principal (/market): nunca usa el login genérico
  // oscuro "PJG System" de la farmacia.
  const isGenericLoginDomain = typeof window !== "undefined"
    && window.location.hostname === "pjgfactsalud.com.pe"
    // Las instancias aisladas por path (/boticaate, /emmanuel, …) se compilan
    // con base propia: aunque vivan en el apex, usan SU marca, no la genérica.
    && publicBase() === "/"
    && !isMarketMode(null);

  const loginCompany = isGenericLoginDomain && publicCompany
    ? {
        ...publicCompany,
        nombreComercial: "PJG System",
        nombre_comercial: "PJG System",
        accentColor: "#1e5fbf",
        accent_color: "#1e5fbf",
        logoData: null,
        logo_data: null,
        logoUrl: null,
      }
    : publicCompany;
  const hasCompanyContext = !!loginCompany;

  const goToSuperAdminApp = () => {
    window.location.href = envVal('VITE_SUPERADMIN_URL', '/superadmin/');
  };

  const handleCreateCompanyFromLanding = () => {
    try {
      sessionStorage.setItem(SA_CREATE_COMPANY_FLAG, "1");
    } catch {}
    goToSuperAdminApp();
  };

  // Sesión caducada: pantalla de aviso; al aceptar se limpia y cae a login.
  if (sessionExpired)
    return (
      <SessionExpiredScreen
        onRelogin={() => {
          try { setStoredAuth(null); } catch {}
          setAuth(null);
          setSessionExpired(false);
        }}
      />
    );

  // Mientras se resuelve la compañía del dominio (F5 sin sesión), evitar el
  // flash de "crear compañía": mostrar un cargando hasta que termine o hasta
  // el timeout de 5s, momento en que se deja pasar la transición normal.
  if (!auth?.access_token && !hasCompanyContext && !companiesLoaded && !bootTimedOut)
    return (
      <div style={{ minHeight: '100vh', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 16, background: '#0b1220', color: '#e2e8f0' }}>
        <div style={{ width: 42, height: 42, border: '3px solid rgba(255,255,255,.18)', borderTopColor: '#4b9fff', borderRadius: '50%', animation: 'pjgspin 0.8s linear infinite' }} />
        <p style={{ margin: 0, fontSize: 14, opacity: .8 }}>Cargando…</p>
        <style>{`@keyframes pjgspin { to { transform: rotate(360deg); } }`}</style>
      </div>
    );

  if (!auth?.access_token && !hasCompanyContext)
    return (
      <NoCompanyLanding
        onCreateCompany={handleCreateCompanyFromLanding}
        onOpenAdmin={goToSuperAdminApp}
      />
    );

  // ── Libro de Reclamaciones PÚBLICO (INDECOPI) ────────────────────────────────
  // El cliente lo abre desde el QR del mostrador con su propio celular y SIN
  // cuenta. Va antes del login a propósito: la norma exige que el consumidor
  // pueda dejar su reclamo, así que ponerlo detrás de una sesión lo haría
  // inservible.
  //
  // Acepta CUALQUIER variante razonable del nombre (reclamo, reclamos,
  // reclamacion(es), libro-de-reclamaciones): quien llega aquí suele teclear la
  // dirección desde un cartel, y mandarlo al login por una «s» de más sería
  // justo el fallo que la norma busca evitar.
  //
  // Con sesión abierta, `#reclamaciones` es la BANDEJA del boticario y manda
  // ella; el formulario público solo se impone cuando no hay sesión o cuando se
  // pide explícitamente con el hash canónico `#/reclamo`.
  const hashActual = typeof window !== 'undefined' ? (window.location.hash || '') : '';
  const pideLibroPublico = /^#\/?(reclamo|reclamos|libro-?de-?reclamaciones)(\/|$)/i.test(hashActual);
  const pideReclamaciones = /^#\/?reclamacion(es)?(\/|$)/i.test(hashActual);
  if (MICRO_MODE && (pideLibroPublico || (pideReclamaciones && !auth?.access_token))) {
    return (
      <Suspense
        fallback={
          <section className="panel">
            <p className="muted">Cargando el libro de reclamaciones…</p>
          </section>
        }
      >
        <PublicReclamacionesView />
      </Suspense>
    );
  }

  // ── Sesión llegada por enlace: se enseña de quién es y se pide un sí ────────
  // Ver leerHandoffPendiente. Un enlace con `#sso=` ya no cambia de identidad
  // en silencio (auditoría 13-09-2026 · A-05).
  if (!auth?.access_token && handoff)
    return (
      <section className="panel" style={{ maxWidth: 460, margin: '10vh auto', padding: 28 }}>
        <h2 style={{ marginTop: 0 }}>Vas a entrar con una sesión recibida</h2>
        <p className="muted" style={{ lineHeight: 1.6 }}>
          El enlace que abriste trae una sesión ya iniciada. Comprueba que es la tuya
          antes de continuar: todo lo que hagas —ventas, caja, clientes— quedará
          registrado a nombre de esta persona.
        </p>
        <dl style={{ display: 'grid', gridTemplateColumns: 'auto 1fr', gap: '6px 14px', margin: '18px 0' }}>
          <dt className="muted">Usuario</dt>
          <dd style={{ margin: 0, fontWeight: 700 }}>{handoff?.user?.name || '(sin nombre)'}</dd>
          <dt className="muted">Correo</dt>
          <dd style={{ margin: 0 }}>{handoff?.user?.email || '(sin correo)'}</dd>
          <dt className="muted">Empresa</dt>
          <dd style={{ margin: 0 }}>{handoff?.company?.nombreComercial || handoff?.company?.slug || '(sin empresa)'}</dd>
        </dl>
        <div style={{ display: 'flex', gap: 10 }}>
          <button
            className="btn"
            onClick={() => { setStoredAuth(handoff); setAuth(handoff); setHandoff(null); }}
          >Sí, soy yo · continuar</button>
          <button
            className="btn ghost"
            onClick={() => setHandoff(null)}
          >No · iniciar sesión yo</button>
        </div>
      </section>
    );

  // ── FLUJO 2: Login de botica específica ──────────────────────────────────────
  // Si no hay auth, mostrar login cuando exista una empresa asociada al dominio
  if (!auth?.access_token) {
    // Camino al login Qwik en curso (efecto de arriba): no pintar LoginView
    // un instante para quitarlo al siguiente.
    if (destinoLoginQwik(window, import.meta.env.BASE_URL))
      return (
        <section className="panel">
          <p className="muted">Cargando acceso…</p>
        </section>
      );
    return (
      <Suspense
        fallback={
          <section className="panel">
            <p className="muted">Cargando acceso…</p>
          </section>
        }
      >
        <LoginView
          onLogin={(authData) => {
            // La SPA está sirviendo `<base>login` porque esta imagen no trae
            // el login Qwik: tras entrar, a la ruta de `?next=` como haría él.
            if (/\/login\/?$/.test(window.location.pathname)) {
              const next = new URLSearchParams(window.location.search).get('next') || '';
              const dir = window.location.pathname.replace(/login\/?$/, '');
              const seguro = next && !/^[a-z][a-z0-9+.-]*:/i.test(next) && !next.startsWith('//') && !next.includes('\\');
              window.location.replace(dir + (seguro ? next.replace(/^\/+/, '') : ''));
              return;
            }
            setAuth(authData);
          }}
          preloadedCompany={loginCompany}
          dark={isGenericLoginDomain}
          onBackToAdmin={
            goToSuperAdminApp
          }
        />
      </Suspense>
    );
  }

  // ── FLUJO 3: App de la botica (con plan gate) ─────────────────────────────────
  const companyPlanId =
    auth?.company?.plan_id || activeCompany?.plan_id || "corporativo";

  const sharedProps = {
    toast,
    products,
    setProducts,
    cashSession,
    setCashSession,
    sales,
    setSales,
    purchases,
    setPurchases,
    digemidAlerts,
    setDigemidAlerts,
    currentUser: effectiveUser,
    activeCompany,
    operationMode,
    marketMode,
    // Ruteo jerárquico micro (#sales/123): params y path de la ruta actual,
    // para que una vista pueda restaurar su detalle tras un F5. Fuera de
    // micro van undefined — ninguna vista normal los lee.
    // Ruta actual (params de la URL) para toda vista: 'catalog/123' →
    // { id: '123' }; '?group_by=cashier' → { group_by: 'cashier' }. Cada vista
    // decide qué restaurar; las que no leen routeParams no cambian.
    routeParams,
    navigate,
    routePath: [logicalView, routeParams?.id, routeParams?.subId].filter(Boolean),
  };

  // Cambiar de detalle A → B dentro de la misma vista (/credito_cliente_detalle/132
  // → /140) remonta el componente: sin esto el estado del primero (fechas,
  // pestaña, datos cargados) se quedaba pegado al segundo. Las vistas que ya
  // sincronizan su id/pestaña con la ruta se excluyen para no perder su estado.
  const SYNC_PROPIO = ['catalog', 'cash', 'users_roles', 'settings', 'sales', 'inventory', 'customers', 'sales_items', 'creditos_hub', 'hc_dia', 'hc_recetas', 'hc_reporte', 'hc_perfil', 'historia_clinica', 'agenda_servicios'];
  const idNumerico = /^\d+$/.test(String(routeParams?.id ?? ''));
  // Cambio de sucursal (branch:changed → branchTick) remonta la vista activa:
  // así ventas/caja/reportes releen con el X-Branch-Id nuevo.
  const detailKey = (branchTick ? `b${branchTick}:` : '')
    + (idNumerico && !SYNC_PROPIO.includes(logicalView) ? `${logicalView}:${routeParams.id}` : logicalView);

  const content =
    // URL vacía y sin espejo local: hasta saber la última vista (pjg_view) no
    // se monta ninguna — antes se montaba el POS de paso (plan 2.1).
    vistaPendiente ? (
      <section className="panel" aria-busy="true">
        <p className="muted">Cargando…</p>
      </section>
    ) :
    noAutorizado ? (
      <NoAutorizadoView
        viewId={viewRequested}
        appNoInstalada={navDefRequested?.microapp && !activeMicroApps.includes(navDefRequested.microapp) ? navDefRequested.microapp : null}
        item={navDefRequested || activeVertical.reportsSubmenu.find(i => i.id === viewRequested) || null}
        homeId={activeVertical.viewFor(homeView) || homeView}
        navigate={navigate}
        currentUser={effectiveUser}
        canManageRoles={permissions.isAdmin || permissions.canAccess('users_roles')}
      />
    ) :
    logicalView === 'dashboard' ? (
      MICRO_MODE ? <MicroDashboardView {...sharedProps} navigate={navigate} />
        : esMovil ? <InicioMovil currentUser={effectiveUser} cashSession={cashSession} digemidAlerts={digemidAlerts} navigate={navigate} activeCompany={activeCompany} />
        : <DashboardView currentUser={effectiveUser} />
    ) :
    logicalView === "pos" ? (
      MICRO_MODE ? (
        <MicroPosView {...sharedProps} navigate={navigate} />
      ) : (
        <POSView
          {...sharedProps}
          pendingPosProduct={pendingPosProduct}
          onClearPendingProduct={() => setPendingPosProduct(null)}
          navigate={navigate}
        />
      )
    ) : logicalView === "cash" ? (
      <CashView
        routeParams={routeParams}
        navigate={navigate}
        key={`cash:${activeCompany?.id || activeCompany?.slug || "default"}`}
        {...sharedProps}
        setView={navigate}
      />
    ) : logicalView === "recargas" ? (
      <RecargasView {...sharedProps} />
    ) : logicalView === "ofertas" ? (
      <MicroOfertasView {...sharedProps} />
    ) : logicalView === "combos" ? (
      // Compatibilidad: #combos sigue abriendo la vista de combos a secas.
      <MicroCombosView {...sharedProps} />
    ) : logicalView === "fiado" ? (
      <MicroFiadoView {...sharedProps} navigate={navigate} />
    ) : logicalView === "panico" ? (
      <MicroPanicoView {...sharedProps} />
    ) : logicalView === "reclamaciones" ? (
      <MicroReclamacionesView {...sharedProps} />
    ) : logicalView === "wa_pedidos" ? (
          <PedidosWhatsAppView {...sharedProps} />
        ) : logicalView === "campanas" ? (
          <CampanasView {...sharedProps} />
        ) : logicalView === "pedidos_cliente" ? (
          <PedidosClienteView {...sharedProps} />
        ) : logicalView === "wa_ventas" ? (
          <WhatsAppVentasView {...sharedProps} />
        ) : logicalView === "wa_repartidores" ? (
          <RepartidoresView {...sharedProps} />
        ) : logicalView === "agenda_servicios" ? (
          <AgendaServiciosView {...sharedProps} />
        ) : logicalView === "vitrina_web" ? (
          <VitrinaWebView {...sharedProps} />
        ) : logicalView === "encarte_digital" ? (
          <EncarteDigitalView {...sharedProps} />
        ) : logicalView === "avisos_whatsapp" ? (
      <AvisosWhatsAppView {...sharedProps} />
    ) : logicalView === "proveedores_micro" ? (
      <MicroProveedoresView {...sharedProps} />
    ) : logicalView === "alertas" ? (
      <MicroAlertasView {...sharedProps} />
    ) : logicalView === "finanzas" ? (
      <MicroFinanzasView {...sharedProps} />
    ) : logicalView === "orden_compra" ? (
      <MicroOrdenCompraView {...sharedProps} />
    ) : logicalView === "sales" ? (
      <SalesReportView
        key={`sales:${activeCompany?.id || activeCompany?.slug || "default"}`}
        toast={toast}
        activeCompany={activeCompany}
        routeParams={routeParams}
        navigate={navigate}
        currentUser={effectiveUser}
      />
    ) : logicalView === "sales_forecast" ? (
      <SalesForecastView toast={toast} navigate={navigate} routeParams={routeParams} />
    ) : logicalView === "sales_by_brand" ? (
      <VentasPorMarcaView navigate={navigate} routeParams={routeParams} />
    ) : logicalView === "sales_items" ? (
      <SalesItemsReportView toast={toast} marketMode={marketMode} navigate={navigate} routeParams={routeParams} />
    ) : logicalView === "purchases_report" ? (
      <PurchasesReportView toast={toast} />
    ) : logicalView === "sales_advanced" ? (
      <SalesAdvancedView {...sharedProps} />
    ) : logicalView === "sales_quotes" ? (
      <SalesQuotesView {...sharedProps} />
    ) : logicalView === "sales_online" ? (
      <SalesOnlineView {...sharedProps} />
    ) : logicalView === "sales_pricelists" ? (
      <SalesPricelistsView {...sharedProps} />
    ) : logicalView === "sales_loyalty" ? (
      <SalesLoyaltyView {...sharedProps} />
    ) : logicalView === "sales_subscriptions" ? (
      <SalesSubscriptionsView {...sharedProps} />
    ) : logicalView === "sales_orders" ? (
      <SalesOrdersView {...sharedProps} />
    ) : logicalView === "sales_delivery" ? (
      <SalesDeliveryView {...sharedProps} />
    ) : logicalView === "sales_invoicing" ? (
      <SalesInvoicingView {...sharedProps} />
    ) : logicalView === "sales_credit_notes" ? (
      <SalesCreditNotesView {...sharedProps} />
    ) : logicalView === "sales_debit_notes" ? (
      <SalesDebitNotesView {...sharedProps} />
    ) : logicalView === "sales_chatter" ? (
      <SalesChatterView {...sharedProps} />
    ) : logicalView === "sales_analytics" ? (
      <SalesAnalyticsView {...sharedProps} />
    ) : logicalView === "sales_goals" ? (
      <SalesGoalsView
        toast={toast}
        activeCompany={activeCompany}
        currentUser={effectiveUser}
      />
    ) : (PURCHASE_VIEW_TABS[safeView] || PURCHASE_VIEW_TABS[logicalView]) ? (
      /* Por URI propia (purchase_orders) o por la lógica de un vertical (pf_purchases → purchases). */
      <PurchasesView
        {...sharedProps}
        initialTab={PURCHASE_VIEW_TABS[safeView] || PURCHASE_VIEW_TABS[logicalView]}
        activeCompany={activeCompany}
      />
    ) : (PERSONAL_VIEW_TABS[safeView] || PERSONAL_VIEW_TABS[logicalView]) ? (
      <PersonalView
        {...sharedProps}
        initialTab={PERSONAL_VIEW_TABS[safeView] || PERSONAL_VIEW_TABS[logicalView]}
        activeCompany={activeCompany}
      />
    ) : logicalView === "catalog" ? (
      <ProductCatalogView {...sharedProps} />
    ) : logicalView === "inventory" ? (
      <InventoryView
        key={`inventory:${activeCompany?.id || activeCompany?.slug || "default"}`}
        {...sharedProps}
        products={products}
        setProducts={setProducts}
      />
    ) : logicalView === "expiring_products" ? (
      <ExpiringProductsView
        key={`expiring-products:${activeCompany?.id || activeCompany?.slug || "default"}`}
        toast={toast}
        activeCompany={activeCompany}
      />
    ) : logicalView === 'billing' ? <BillingView /> : logicalView === "digemid" ? (
      <DigemidAlertsView
        alerts={digemidAlerts}
        setAlerts={setDigemidAlerts}
        products={products}
        setProducts={setProducts}
        toast={toast}
        navigate={navigate}
        routeParams={routeParams}
      />
    ) : logicalView === "digemid_retiros" ? (
      <RetirosView toast={toast} />
    ) : logicalView === "compliance" ? (
      <ComplianceFormatsView currentUser={effectiveUser} toast={toast} />
    ) : logicalView === "guias_remision" ? (
      <GuiaRemisionView {...sharedProps} />
    ) : logicalView === "delivery" ? (
      <DeliveryView {...sharedProps} />
    ) : logicalView === "receipts_report" ? (
      <ReceiptsReportView {...sharedProps} />
    ) : logicalView === "sales_daily" ? (
      <SalesDailyReportView {...sharedProps} />
    ) : logicalView === "reports" ? (
      <ReportsHomeView />
    ) : logicalView === "diagnostics" ? (
      <SemanticDiagnosticsView
        setView={navigate}
        toast={toast}
        products={products}
        sales={sales}
      />
    ) : logicalView === "tutorials" ? (
      <TutorialsView
        setView={navigate}
        onStartTour={setActiveMissionTour}
        onOpenGuideChoice={() => setShowGuideChoice(true)}
      />
    ) : logicalView === "manuales" ? (
      <ManualesView
        setView={navigate}
        currentUser={effectiveUser}
        toast={toast}
        activeCompany={activeCompany}
        marketMode={marketMode}
      />
    ) : logicalView === 'market_orders' ? (
      <MarketOrdersView toast={toast} />
    ) : logicalView === 'market_ask' ? (
      <MarketAskView toast={toast} />
    ) : logicalView === 'market_guardian' ? (
      <MarketGuardianView toast={toast} />
    ) : logicalView === 'market_insights' ? (
      <MarketInsightsView toast={toast} />
    ) : logicalView === 'creditos_hub' ? (
      <CreditosHubView toast={toast} navigate={navigate} routeParams={routeParams} />
    ) : logicalView === 'credito_cliente_detalle' ? (
      <CreditoClienteDetalleView toast={toast} navigate={navigate} routeParams={routeParams} />
    ) : logicalView === 'cotizaciones' ? (
      <CotizacionesView toast={toast} products={products} activeCompany={activeCompany} currentUser={effectiveUser} navigate={navigate} initialTab="cotizaciones" />
    ) : logicalView === 'ventas_pendientes' ? (
      <CotizacionesView toast={toast} products={products} activeCompany={activeCompany} currentUser={effectiveUser} navigate={navigate} initialTab="pendientes" />
    ) : logicalView === 'expenses' ? (
      <ExpensesView toast={toast} navigate={navigate} routeParams={routeParams} />
    ) : (logicalView === 'market_purchases' || logicalView === 'payables') ? (
      <MarketPurchasesView toast={toast} products={products} setProducts={setProducts} activeCompany={activeCompany} initialTab={logicalView === "payables" ? "payables" : undefined} />
    ) : logicalView === 'market_credit' ? (
      <MarketCreditView toast={toast} currentUser={effectiveUser} navigate={navigate} />
    ) : logicalView === 'agent_services_farmacia' ? (
      <AgentServicesFarmaciaView toast={toast} activeCompany={activeCompany} currentUser={effectiveUser} mode="yape" />
    ) : logicalView === 'agent_services_celular' ? (
      <AgentServicesFarmaciaView toast={toast} activeCompany={activeCompany} currentUser={effectiveUser} mode="celular" />
    ) : logicalView === 'customers' ? (
      <CustomersView currentUser={effectiveUser} toast={toast} activeCompany={activeCompany} routeParams={routeParams} navigate={navigate} />
    ) : logicalView === 'users_roles' ? (
      <EquipoAccesosView currentUser={effectiveUser} toast={toast} activeCompany={activeCompany} navigate={navigate} routeParams={routeParams}
        initialTab={view === 'accesos_roles' ? 'accesos' : view === 'role_simulator' ? 'simulador' : 'usuarios'} />
    ) : logicalView === 'lavanderia' ? (
      <LavanderiaView currentUser={effectiveUser} toast={toast} navigate={navigate} routeParams={routeParams} />
    ) : ['historia_clinica', 'hc_dia', 'hc_recetas', 'hc_reporte', 'hc_perfil'].includes(logicalView) ? (
      <HistoriaClinicaView currentUser={effectiveUser} toast={toast} navigate={navigate} routeParams={routeParams}
        vistaMenu={{ hc_dia: 'dia', hc_recetas: 'recetas', hc_reporte: 'reporte', hc_perfil: 'perfil', historia_clinica: routeParams?.id ? 'paciente' : 'dia' }[logicalView] || 'dia'} />
    ) : logicalView === 'temas' ? (
      <TemasView toast={toast} currentUser={effectiveUser} />
    ) : logicalView === 'pos_designer' ? (
      <PosDesignerView toast={toast} currentUser={effectiveUser} navigate={navigate} />
    ) : logicalView === 'sucursales' ? (
      <SucursalesView toast={toast} navigate={navigate} />
    ) : logicalView === 'microhub' ? (
      /* La tienda de aplicaciones lleva su propia identidad visual (Pharma
         Violet). El wrapper acota la paleta a esta vista: el resto del sistema
         (sidebar, topbar, demás vistas) conserva el tema elegido. */
      <div data-theme="pharma-violet">
        <MicroHubView currentUser={effectiveUser} toast={toast} navigate={navigate} />
      </div>
    ) : logicalView === 'analytics_360' ? (
      <Analytics360View currentUser={effectiveUser} toast={toast} navigate={navigate} routeParams={routeParams} />
    ) : logicalView === 'nl_analytics' ? (
      <NlAnalyticsView toast={toast} navigate={navigate} />
    ) : logicalView === 'management_copilot' ? (
      <ManagementCopilotView toast={toast} navigate={navigate} />
    ) : logicalView === 'decision_memory' ? (
      <DecisionMemoryView toast={toast} navigate={navigate} routeParams={routeParams} />
    ) : logicalView === 'pharma_search' ? (
      <PharmaSearchView toast={toast} navigate={navigate} />
    ) : logicalView === 'equivalencias' ? (
      <EquivalenciasView toast={toast} navigate={navigate} routeParams={routeParams} />
    ) : logicalView === 'innomax_dashboard' ? (
      <InnomaxDashboardView toast={toast} navigate={navigate} />
    ) : logicalView === 'innomax_incidencias' ? (
      <InnomaxIncidenciasView toast={toast} navigate={navigate} />
    ) : logicalView === 'innomax_clientes' ? (
      <InnomaxClientesView toast={toast} navigate={navigate} />
    ) : logicalView === 'innomax_cliente_detalle' ? (
      <InnomaxClienteDetalleView toast={toast} navigate={navigate} routeParams={routeParams} />
    ) : logicalView === 'innomax_sede_detalle' ? (
      <InnomaxSedeDetalleView toast={toast} navigate={navigate} routeParams={routeParams} />
    ) : logicalView === 'innomax_sedes' ? (
      <InnomaxSedesView toast={toast} navigate={navigate} />
    ) : logicalView === 'innomax_equipos' ? (
      <InnomaxEquiposView toast={toast} navigate={navigate} />
    ) : logicalView === 'innomax_mantenimientos' ? (
      <InnomaxMantenimientosView toast={toast} navigate={navigate} />
    ) : logicalView === 'innomax_usuarios' ? (
      <InnomaxUsuariosView toast={toast} navigate={navigate} />
    ) : logicalView === 'innomax_reportes' ? (
      <InnomaxReportesView toast={toast} navigate={navigate} />
    ) : logicalView === 'innomax_gerencia' ? (
      <InnomaxGerenciaView toast={toast} navigate={navigate} />
    ) : logicalView === 'innomax_informes' ? (
      <InnomaxInformesView toast={toast} navigate={navigate} />
    ) : logicalView === 'innomax_tecnicos' ? (
      <InnomaxTecnicosView toast={toast} navigate={navigate} />
    ) : logicalView === 'innomax_demo' ? (
      <InnomaxDemoView toast={toast} navigate={navigate} />
    ) : logicalView === 'innomax_pase' ? (
      <InnomaxPaseView toast={toast} navigate={navigate} />
    ) : logicalView === 'frigo_dashboard' ? (
      <FrigoDashboardView toast={toast} navigate={navigate} />
    ) : logicalView === 'frigo_recepcion' ? (
      <FrigoReceptionView toast={toast} navigate={navigate} />
    ) : logicalView === 'frigo_ventas' ? (
      <FrigoSalesReportView toast={toast} navigate={navigate} activeCompany={activeCompany} />
    ) : logicalView === 'frigo_valorizacion' ? (
      <FrigoValorizacionView toast={toast} navigate={navigate} />
    ) : logicalView === 'frigo_creditos' ? (
      <FrigoCreditosView toast={toast} navigate={navigate} />
    ) : logicalView === 'frigo_producto_vendido' ? (
      <FrigoProductoVendidoView toast={toast} navigate={navigate} activeCompany={activeCompany} />
    ) : logicalView === 'morning_report' ? (
      <MorningReportView toast={toast} navigate={navigate} />
    ) : logicalView === 'expiring_promos' ? (
      <ExpiringPromosView toast={toast} navigate={navigate} />
    ) : logicalView === 'cross_sell' ? (
      <CrossSellView toast={toast} navigate={navigate} />
    ) : logicalView === 'demand_forecast' ? (
      <DemandForecastView toast={toast} navigate={navigate} />
    ) : logicalView === 'customers_repurchase' ? (
      <PerfilesCompraView toast={toast} navigate={navigate} routeParams={routeParams} />
    ) : logicalView === 'perfiles_cartera' ? (
      <PerfilesCarteraView toast={toast} navigate={navigate} routeParams={routeParams} />
    ) : logicalView === 'pricing_lab' ? (
      <PricingLabView toast={toast} navigate={navigate} />
    ) : logicalView === 'digemid_import' ? (
      /* Ya sin entrada propia en el menú: es la pestaña «Importar» de Precios
         de Mercado. El id se conserva para los enlaces internos viejos. */
      <MarketPricesView toast={toast} navigate={navigate} seccionInicial="importar" />
    ) : logicalView === 'market_prices' ? (
      <MarketPricesView toast={toast} navigate={navigate} />
    ) : logicalView === 'staff_planner' ? (
      <StaffPlannerView toast={toast} navigate={navigate} />
    ) : logicalView === 'store_optimization' ? (
      <StoreOptimizationView toast={toast} navigate={navigate} />
    ) : logicalView === 'bi_commercial' ? (
      <BiCommercialView currentUser={effectiveUser} toast={toast} navigate={navigate} routeParams={routeParams} />
    ) : logicalView === 'servicios' ? (
      <ServiciosView toast={toast} navigate={navigate} routeParams={routeParams} />
    ) : logicalView === 'principios_activos' ? (
      <PrincipiosActivosView toast={toast} />
    ) : logicalView === 'patologias' ? (
      <PatologiasView toast={toast} />
    ) : logicalView === 'estado_resultados' ? (
      <EstadoResultadosView toast={toast} navigate={navigate} routeParams={routeParams} />
    ) : logicalView === 'profitability' ? (
      <ProfitabilityView currentUser={effectiveUser} toast={toast} navigate={navigate} routeParams={routeParams} />
    ) : logicalView === 'lotes' ? (
      <LotesView toast={toast} navigate={navigate} routeParams={routeParams} />
    ) : logicalView === 'inventory_guardian' ? (
      <InventoryGuardianView currentUser={effectiveUser} toast={toast} navigate={navigate} routeParams={routeParams} />
    ) : logicalView === 'expiry_guardian' ? (
      <ExpiryGuardianView currentUser={effectiveUser} toast={toast} navigate={navigate} />
    ) : logicalView === 'risk_audit' ? (
      <RiskAuditView currentUser={effectiveUser} toast={toast} navigate={navigate} />
    ) : logicalView === 'geomarket' ? (
      <GeoMarketView currentUser={effectiveUser} toast={toast} navigate={navigate} />
    ) : logicalView === 'geomarket_google' ? (
      <GeoMarketGoogleView currentUser={effectiveUser} toast={toast} navigate={navigate} />
    ) : logicalView === 'official_data' ? (
      <OfficialDataView currentUser={effectiveUser} toast={toast} navigate={navigate} />
    ) : logicalView === 'zona_360' ? (
      <Zona360View currentUser={effectiveUser} toast={toast} navigate={navigate} />
    ) : logicalView === 'impulso_360' ? (
      <Impulso360View currentUser={effectiveUser} toast={toast} navigate={navigate} />
    ) : logicalView === 'renipress_locales' ? (
      <RenipressLocalesView currentUser={effectiveUser} toast={toast} navigate={navigate} />
    ) : logicalView === 'extensions' ? (
      <ExtensionsView currentUser={effectiveUser} toast={toast} navigate={navigate} />
    ) : logicalView === "production" ? (
      <ProductionView />
    ) : logicalView === "test_results" ? (
      <TestResultsView currentUser={effectiveUser} toast={toast} navigate={navigate} />
    ) : logicalView === "settings" ? (
      <SettingsView
        routeParams={routeParams}
        theme={theme}
        setTheme={setTheme}
        toast={toast}
        companies={companies}
        activeCompanyId={activeCompanyId}
        activeCompany={activeCompany}
        upsertCompany={upsertCompany}
        deleteCompany={deleteCompany}
        switchCompany={switchCompany}
        currentUser={effectiveUser}
        navigate={navigate}
      />
    ) : (
      <section className="panel">
        <h2>{safeView}</h2>
        <p className="muted">Vista en construcción.</p>
      </section>
    );

  return (
    <PlanProvider planId={companyPlanId}>
      <>
        {getImpersonation() && <ImpersonationBanner toast={toast} />}
        {previewRole && <PreviewRoleBanner previewRole={previewRole} />}
        {soporteCerrado && <SoporteCerradoModal onDone={() => { setSoporteCerrado(false); logout(); }} />}
        {branchGate.gateProps && (
          <BranchGateModal
            branches={branchGate.gateProps.branches}
            user={effectiveUser}
            initialBranchId={branchGate.gateProps.initialBranchId}
            onSelect={branchGate.gateProps.onSelect}
            onPostpone={branchGate.gateProps.onPostpone}
          />
        )}
        <AppShell
          view={safeView}
          setView={navigate}
          routeParams={routeParams}
          theme={theme}
          setTheme={setTheme}
          currentUser={effectiveUser}
          onLogout={logout}
          cashSession={cashSession}
          companies={companies}
          activeCompanyId={activeCompanyId}
          switchCompany={switchCompany}
          onOpenOnboarding={() => {
            setGuideChoiceFromTopbar(true);
            setShowGuideChoice(true);
          }}
          branchSwitcher={
            <BranchSwitcher
              branches={branchGate.branches}
              activeBranchId={activeBranchId}
              onSwitch={branchGate.switchBranch}
            />
          }
          products={products}
          operationMode={operationMode}
          marketMode={marketMode}
        >
          {/* Migas de pan del micro: solo módulos de la nav micro (nunca en
              el POS). Fuera de micro no se monta — cero cambios. */}
          {MICRO_MODE && (
            <MicroBreadcrumbs
              view={logicalView}
              routeParams={routeParams}
              navigate={navigate}
            />
          )}
          <Suspense
            fallback={
              <section className="panel">
                <p className="muted">Cargando módulo...</p>
              </section>
            }
          >
            <ViewErrorBoundary key={detailKey} onHome={() => navigate(activeVertical.home)}>
              {content}
            </ViewErrorBoundary>
          </Suspense>
        </AppShell>

        {/* Banner/píldora de conexión: solo fuera del modo MICRO (sin offline). */}
        {!MICRO_MODE && <GlobalOfflineBanner />}
        {!MICRO_MODE && <OfflinePrefetchPill state={offlinePrefetch} />}
        {/* O6: el POS pinta la última copia mientras llega el stock real. */}
        {posDeCopia && logicalView === "pos" && (
          <div role="status" className="pos-actualizando">
            <span className="badge warning">Actualizando stock…</span>
          </div>
        )}

        {marketMode && <KipuSuggestions />}

        <GeminiRAGChat
          open={showRAGChat}
          onClose={() => setShowRAGChat(false)}
          onSendToPos={(products) => {
            setPendingPosProduct(products);
            navigate('pos');
          }}
          toast={toast}
        />

        {/* Onboarding flotante: fuera del modo micro (la vista tutorials no existe ahí) */}
        {!MICRO_MODE && (
          <>
        <button
          className="floating-guide-choice btn ghost"
          onClick={() => setShowGuideChoice(true)}
          title="Elegir cómo aprender"
        >
          🎓 ¿Cómo aprender?
        </button>
        <button
          className="floating-onboarding btn primary"
          onClick={() => setShowSystemOnboarding(true)}
          title="Abrir guía inicial"
        >
          🎓 Guía
        </button>
        <button
          className="floating-tutorials btn ghost"
          onClick={() => navigate("tutorials")}
          title="Abrir tutoriales guiados"
        >
          📘 Tutoriales
        </button>
          </>
        )}
        <FirstLoginGuideChoice
          open={showGuideChoice}
          vertical={activeVertical}
          fromTopbar={guideChoiceFromTopbar}
          onSelect={
            guideChoiceFromTopbar
              ? handleGuideChoiceFromTopbar
              : handleFirstGuideChoice
          }
          onClose={() => {
            setShowGuideChoice(false);
            setGuideChoiceFromTopbar(false);
          }}
        />
        <CommandCenter
          open={command}
          onClose={() => setCommand(false)}
          setView={navigate}
        />
        <EdgeAiChatbot
          setView={navigate}
          products={products}
          cashSession={cashSession}
          sales={sales}
          purchases={purchases}
          digemidAlerts={digemidAlerts}
          currentUser={effectiveUser}
          toast={toast}
          mascotId={activeCompany?.mascot || activeVertical.assistant.mascotId}
          assistantName={activeCompany?.assistantName || activeVertical.assistant.name}
          onAddProductToPos={(product) => {
            setPendingPosProduct(product);
            navigate("pos");
          }}
        />
        <Suspense fallback={null}>
          <FullSystemOnboarding
            open={showSystemOnboarding}
            guideMode={onboardingGuideMode}
            onClose={() => setShowSystemOnboarding(false)}
            setView={navigate}
            onStartTour={setActiveMissionTour}
            onFinish={() => {
              completeOnboarding(onboardingGuideMode);
              setShowSystemOnboarding(false);
            }}
          />
          <GuidedMissionTour
            open={!!activeMissionTour}
            mission={activeMissionTour}
            onClose={() => {
              if (activeMissionTour?.meta?.onboardingChoiceMode)
                completeOnboarding(activeMissionTour.meta.onboardingChoiceMode);
              setActiveMissionTour(null);
            }}
            setView={navigate}
          />
        </Suspense>
        <ToastContainer toasts={toasts} />
      </>
    </PlanProvider>
  );
}

export default App;
